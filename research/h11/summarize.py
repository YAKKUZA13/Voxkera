import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median

MODES = ("seq", "transfer", "arv")
LABELS = {"seq": "Sequential", "transfer": "Worker / transfer", "arv": "ARV / run"}
COLORS = {"seq": "#475569", "transfer": "#2563eb", "arv": "#087f5b"}
STAGES = ("endToEndMs", "prepMs", "dispatchMs", "kernelSpanMs", "deliveryTailMs", "publishMs",
          "meshWorkMs", "clipWorkMs", "unpackWorkMs")
RACES = {"center": True, "side-neighbor": True, "diagonal-neighbor": True, "nondependency": False}


def describe(values):
    data = sorted(values)

    def percentile(p):
        return data[math.ceil(p * len(data)) - 1]

    return {"n": len(data), "p50": median(data), "p95": percentile(.95), "p99": percentile(.99), "max": data[-1]}


def code(config):
    return f'{config["side"]}/{config["fixture"]}/{config["workload"]}/{config["count"]}'


def signature_valid(signatures):
    return all(len(signature) == 3 and all(isinstance(value, int) and value >= 0 for value in signature)
               for signature in signatures)


def analyze(source):
    env_data = (source / "environment.json").read_bytes()
    build_data = (source / "build.json").read_bytes()
    geometry_data = (source / "geometry-checks.json").read_bytes()
    raw_path = source / "trials.ndjson"
    raw = raw_path.read_bytes() if raw_path.exists() else gzip.decompress((source / "trials.ndjson.gz").read_bytes())
    env, build = json.loads(env_data), json.loads(build_data)
    assert hashlib.sha256(build_data).hexdigest() == env["buildSha256"]
    assert build["registered"] == ["executeArv"] and len(build["engine"]) == 2
    checks = json.loads(geometry_data)["validations"]
    assert len(checks) == 14
    for side in (16, 32):
        cases = {item["fixture"]: item for item in checks if item["side"] == side}
        assert cases["solid"]["spanningUnionQuads"] > 0 and cases["solid"]["occludedSeamFaces"] > 0
        assert cases["mixed"]["seamFaces"] > 0
        assert cases["mixed-edited"]["seamFaces"] > 0 and cases["empty"]["faces"] == 0
        assert cases["corner-ao"]["faces"] > 0 and cases["empty-owner-solid-neighbor"]["faces"] == 6
        assert cases["omitted-halo-negative-control"]["falseFaceDetected"]
        assert all(item["unionFaces"] == item["faces"] for item in cases.values() if item.get("unionFaces") is not None)

    records = iter(json.loads(line) for line in raw.splitlines() if line)
    opens, trials, races = defaultdict(list), defaultdict(dict), defaultdict(list)
    assert tuple(env["modes"]) == MODES and len(env["order"]) == env["blocks"]
    for block, order in enumerate(env["order"]):
        assert sorted(order["modes"]) == sorted(MODES)
        assert sorted(map(code, order["cases"])) == sorted(map(code, env["configurations"]))
        for mode in order["modes"]:
            opened = next(records)
            assert (opened["phase"], opened["block"], opened["mode"]) == ("open", block, mode)
            assert 0 <= opened["importMs"] <= opened["readyMs"]
            opens[mode].append(opened)
            if block == 0:
                for side in (16, 32):
                    result = next(records)
                    assert (result["phase"], result["mode"], result["side"]) == ("race", mode, side)
                    assert {row["name"]: row["rejected"] for row in result["checks"]} == RACES
                    assert len(result["checks"]) == len(RACES)
                    assert all(check["retry"] for check in result["checks"])
                    assert signature_valid([check["signature"] for check in result["checks"]])
                    races[side].append(result["checks"])
            for config in order["cases"]:
                row = next(records)
                assert (row["phase"], row["block"], row["mode"], row["config"]) == ("trial", block, mode, config)
                assert row["seed"] == 417 + block * 107 and len(row["timings"]) == env["samples"]
                if mode == "seq":
                    assert row["workerPeak"] == 0
                elif mode == "transfer":
                    assert row["workerPeak"] == env["workers"]
                else:
                    assert row["workerPeak"] >= env["workers"]
                for sample in row["timings"]:
                    assert sample["accepted"] == len(sample["signatures"]) == config["count"]
                    assert signature_valid(sample["signatures"])
                    assert sample["replyBytes"] == sum(pack[0] * 47 * 8 for pack in sample["signatures"])
                    assert all(math.isfinite(sample[k]) and sample[k] >= 0 for k in STAGES)
                    assert abs(sample["endToEndMs"] - sample["prepMs"] - sample["dispatchMs"] - sample["publishMs"]) < .005
                trials[(code(config), mode)][block] = row
    assert next(records, None) is None
    assert all(len(results) == 3 and results[0] == results[1] == results[2] for results in races.values())

    conditions = {code(config): config for config in env["configurations"]}
    summary, comparisons, thresholds = {}, {}, {}
    total_samples = total_chunks = 0
    for name, config in conditions.items():
        by_mode = {mode: trials[(name, mode)] for mode in MODES}
        for block in range(env["blocks"]):
            signatures = [[row["signatures"] for row in by_mode[mode][block]["timings"]] for mode in MODES]
            assert signatures[0] == signatures[1] == signatures[2], f"Mesh payload changed for {name} #{block}"
        for mode, series in by_mode.items():
            samples = [sample for row in series.values() for sample in row["timings"]]
            total_samples += len(samples)
            total_chunks += sum(s["accepted"] for s in samples)
            statistics = {field: describe([s[field] for s in samples]) for field in STAGES}
            summary[f"{name}/{mode}"] = {
                **statistics, "chunksPerSecondAtP50": config["count"] * 1000 / statistics["endToEndMs"]["p50"],
                "replyBytes": describe([s["replyBytes"] for s in samples]),
                "workerPoolPeaks": sorted({row["workerPeak"] for row in series.values()}),
            }

        def compare(baseline, candidate):
            ratios = []
            for block in range(env["blocks"]):
                left = median(t["endToEndMs"] for t in by_mode[baseline][block]["timings"])
                right = median(t["endToEndMs"] for t in by_mode[candidate][block]["timings"])
                ratios.append(left / right)
            wins = sum(ratio > 1 for ratio in ratios)
            return {"median": median(ratios), "ratios": ratios, "candidateFasterBlocks": wins,
                    "practical": env["blocks"] == 7 and wins >= 6 and median(ratios) >= 1.1}

        comparisons[name] = {f"{candidate}/speedup-over/{baseline}": compare(baseline, candidate)
                             for baseline, candidate in (("seq", "transfer"), ("seq", "arv"), ("transfer", "arv"))}
    for side in (16, 32):
        for mode in ("transfer", "arv"):
            passed = [size for size in (1, 2, 4, 8)
                      if comparisons[f"{side}/mixed/load/{size}"][f"{mode}/speedup-over/seq"]["practical"]]
            thresholds[f"{side}/{mode}"] = {"firstMeasuredPassingBatch": min(passed) if passed else None,
                                            "passingBatches": passed}
    result = {
        "audit": {"blocks": env["blocks"], "contexts": sum(map(len, opens.values())), "pairedConditions": len(conditions),
                  "timedBatches": total_samples, "acceptedChunks": total_chunks,
                  "unitFacesChecked": sum(item.get("faces", 0) for item in checks), "geometryChecks": len(checks),
                  "versionChecks": sum(len(checks) for group in races.values() for checks in group)},
        "startup": {mode: {field: describe([row[field] for row in series]) for field in ("importMs", "readyMs")}
                    for mode, series in opens.items()},
        "conditions": summary, "pairwise": comparisons, "thresholds": thresholds,
    }
    return result, env_data, build_data, geometry_data, raw


def plot(result, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(2, 2, figsize=(10, 7), layout="constrained")
    sizes = [1, 2, 4, 8]
    for col, side in enumerate((16, 32)):
        for mode in MODES:
            data = [result["conditions"][f"{side}/mixed/load/{size}/{mode}"]["endToEndMs"] for size in sizes]
            axes[0, col].plot(sizes, [item["p50"] for item in data], marker="o", label=LABELS[mode], color=COLORS[mode])
            axes[0, col].plot(sizes, [item["p95"] for item in data], linestyle=":", color=COLORS[mode])
        for mode in ("transfer", "arv"):
            data = [result["pairwise"][f"{side}/mixed/load/{size}"][f"{mode}/speedup-over/seq"] for size in sizes]
            axes[1, col].plot(sizes, [item["median"] for item in data], marker="o", label=LABELS[mode], color=COLORS[mode])
        axes[0, col].set(yscale="log", title=f"Mixed terrain · {side}³ chunks", ylabel="End-to-end ms (p50; dotted p95)")
        axes[1, col].axhline(1.1, color="#64748b", linestyle="--", linewidth=1)
        axes[1, col].set(xlabel="Chunks per batch", ylabel="Paired speedup over sequential")
        for ax in (axes[0, col], axes[1, col]):
            ax.set_xticks(sizes)
            ax.grid(axis="y", alpha=.22)
    axes[0, 0].legend(fontsize=9)
    fig.suptitle("H11 · Chunk meshing with halo and checked publication")
    fig.savefig(output / "latency.png", dpi=160)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    result, env_data, build_data, geometry_data, raw = analyze(args.source)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "summary.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    (args.output / "environment.json").write_bytes(env_data)
    (args.output / "build.json").write_bytes(build_data)
    (args.output / "geometry-checks.json").write_bytes(geometry_data)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(raw, mtime=0))
    if args.plot:
        plot(result, args.output)
    print(json.dumps(result["audit"]))


if __name__ == "__main__":
    main()
