import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median

FIELDS = ("totalMs", "uploadMs", "deliveryMs", "readbackMs", "kernelMs")
CPU_MODES = ("ts32", "sab", "arv")
LABELS = {"ts32": "TypeScript float32", "ts64": "TypeScript float64", "sab": "Workers/SAB",
          "arv": "ARV threads", "webgpu": "WebGPU"}
COLORS = {"ts32": "#b45309", "ts64": "#8f969f", "sab": "#2563eb", "arv": "#087f5b", "webgpu": "#8b5cf6"}


def describe(values):
    data = sorted(value for value in values if value is not None)
    if not data:
        return None

    def percentile(fraction):
        return data[math.ceil(fraction * len(data)) - 1]

    return {"n": len(data), "p50": median(data), "p95": percentile(.95), "p99": percentile(.99), "max": data[-1]}


def audit_trial(row, count, warmup, sample_count, dimension, lanes, timestamp_query):
    mode = row["mode"]
    assert row["size"] == count and len(row["samples"]) == sample_count
    assert row["setupMs"] >= 0 and math.isfinite(row["setupMs"])
    error = row["correctness"]
    assert error["compared"] == (1 + warmup + sample_count) * dimension * count
    assert 0 <= error["maxRatio"] <= 1 and 0 <= error["maxAbs"] and math.isfinite(error["maxAbs"])
    for sample in [row["first"], *row["samples"]]:
        for field in FIELDS:
            duration = sample[field]
            if field == "kernelMs" and mode == "webgpu" and not timestamp_query:
                assert duration is None
            else:
                assert duration >= 0 and math.isfinite(duration)
        assert abs(sample["totalMs"] - sum(sample[field] for field in FIELDS[1:4])) < .001
        if mode == "sab":
            assert sample["activeWorkers"] == lanes
        elif mode == "arv":
            assert 1 <= sample["activeWorkers"] <= lanes
        else:
            assert sample["activeWorkers"] == 0
        if mode != "webgpu":
            assert sample["kernelMs"] <= sample["deliveryMs"] + .025
    if row["phase"] == "trial":
        peak = row["workerPeak"]
        if mode == "arv":
            assert peak >= lanes
        else:
            assert peak == (lanes if mode == "sab" else 0)


def audit(raw, env, build_bytes):
    assert env["buildSha256"] == hashlib.sha256(build_bytes).hexdigest()
    assert env["experiment"] == "H13"
    build = json.loads(build_bytes)
    assert build["workerEntry"] == "splineRange" and {"F64", "outOfBounds"} <= build["helpers"].keys()
    rows = (json.loads(line) for line in raw.splitlines() if line)
    trials = defaultdict(list)
    cold = defaultdict(list)
    unsupported = defaultdict(set)
    fixture = {}
    adapters = {}
    for block, order in enumerate(env["order"]):
        assert sorted(order["modes"]) == sorted(env["modes"])
        assert sorted(order["sizes"]) == sorted(env["sizes"])
        assert sorted(order["profiles"]) == sorted(profile["id"] for profile in env["profiles"])
        for mode in order["modes"]:
            opened = next(rows)
            assert (opened["phase"], opened["block"], opened["mode"]) == ("open", block, mode)
            for field in ("pageMs", "openMs"):
                assert opened[field] >= 0 and math.isfinite(opened[field])
            info = opened.get("info", {})
            if "unsupported" in opened:
                assert mode == "webgpu" and opened["unsupported"]
                unsupported[mode].add(opened["unsupported"])
                continue
            if mode == "webgpu":
                assert info and not info.get("isFallbackAdapter")
                assert adapters.get(mode, info) == info
                adapters[mode] = info
            first = next(rows)
            assert (first["phase"], first["block"], first["mode"], first["profile"]) == (
                "cold", block, mode, env["profiles"][0]["id"])
            audit_trial(first, env.get("coldSize", env["sizes"][0]), 0, 0, env["dimensions"], env["lanes"], info.get("timestampQuery"))
            cold[mode].append({**first, "openMs": opened["openMs"], "pageMs": opened["pageMs"]})
            for profile in order["profiles"]:
                actual = next(rows)
                assert (actual["phase"], actual["block"], actual["mode"], actual["profile"]) == (
                    "fixture", block, mode, profile)
                data = {field: actual[field] for field in ("degree", "knots", "controls", "edges", "controlCount")}
                spec = next(spec for spec in env["profiles"] if spec["id"] == profile)
                assert actual["degree"] == spec["degree"]
                assert all(knot in data["edges"] for knot in set(data["knots"]))
                assert len(data["knots"]) == data["controlCount"] + data["degree"] + 1
                assert len(data["controls"]) == data["controlCount"] * env["dimensions"]
                assert fixture.get(profile, data) == data
                fixture[profile] = data
                for size in order["sizes"]:
                    row = next(rows)
                    assert (row["phase"], row["block"], row["mode"], row["profile"]) == ("trial", block, mode, profile)
                    audit_trial(row, size, env["warmup"], env["sampleCount"], env["dimensions"], env["lanes"],
                                info.get("timestampQuery"))
                    trials[(profile, size, mode)].append(row)
    assert next(rows, None) is None
    assert len(env["order"]) == env["blocks"]
    for mode in env["modes"]:
        assert (len(cold[mode]) == env["blocks"]) != bool(unsupported[mode])
    return trials, cold, fixture, adapters, {mode: sorted(reasons) for mode, reasons in unsupported.items() if reasons}


def summarize(data, env):
    trials, cold, fixture, adapters, unsupported = data
    metrics = {}
    correctness = defaultdict(lambda: {"maxAbs": 0.0, "maxRatio": 0.0, "compared": 0})
    for (profile, size, mode), rows in sorted(trials.items()):
        assert len(rows) == env["blocks"]
        times = [sample for row in rows for sample in row["samples"]]
        values = {field: describe([sample[field] for sample in times]) for field in FIELDS}
        p50 = values["totalMs"]["p50"]
        metrics[f"{profile}/{size}/{mode}"] = {
            **values, "pointsPerSecondAtP50": size * 1000 / p50 if p50 else None,
            "setupMs": describe([row["setupMs"] for row in rows]),
            "firstMs": describe([row["first"]["totalMs"] for row in rows]),
            "distinctWorkers": dict(sorted(Counter(sample["activeWorkers"] for sample in times).items())),
            "poolPeaks": sorted({row["workerPeak"] for row in rows}),
            "blocks": [{"block": row["block"], "medianMs": median(sample["totalMs"] for sample in row["samples"])}
                       for row in rows],
        }
    for row in [row for rows in trials.values() for row in rows] + [row for rows in cold.values() for row in rows]:
        errors = correctness[f'{row["profile"]}/{row["mode"]}']
        for field in ("maxAbs", "maxRatio"):
            errors[field] = max(errors[field], row["correctness"][field])
        errors["compared"] += row["correctness"]["compared"]
    cold_metrics = {
        mode: {**{field: describe([row[field] for row in rows]) for field in ("pageMs", "openMs", "setupMs")},
               "firstMs": describe([row["first"]["totalMs"] for row in rows]),
               "openThroughFirstMs": describe([row["openMs"] + row["setupMs"] + row["first"]["totalMs"] for row in rows]),
               "fromNavigationThroughFirstMs": describe([row["pageMs"] + row["openMs"] + row["setupMs"] + row["first"]["totalMs"]
                                                        for row in rows])}
        for mode, rows in cold.items() if rows
    }
    comparisons, crossover = {}, {}
    if "webgpu" in adapters:
        required_wins = math.ceil(env["blocks"] * 6 / 7)
        for profile in fixture:
            qualifying = []
            for size in env["sizes"]:
                by_mode = {mode: {row["block"]: row["medianMs"] for row in metrics[f"{profile}/{size}/{mode}"]["blocks"]}
                           for mode in (*CPU_MODES, "webgpu")}
                fastest_modes = [min(CPU_MODES, key=lambda mode: by_mode[mode][block]) for block in range(env["blocks"])]
                ratios = [by_mode[mode][block] / by_mode["webgpu"][block] for block, mode in enumerate(fastest_modes)]
                wins = sum(ratio > 1 for ratio in ratios)
                qualify = median(ratios) >= 1.1 and wins >= required_wins
                qualifying.append(qualify)
                comparisons[f"{profile}/{size}"] = {
                    "medianBestCpuOverGpu": median(ratios), "gpuWins": wins, "requiredWins": required_wins,
                    "qualifies": qualify, "ratios": ratios, "fastestCpuByBlock": fastest_modes,
                }
            found = next((index for index in range(len(qualifying) - 1) if qualifying[index] and qualifying[index + 1]), None)
            sizes = env["sizes"]
            crossover[profile] = None if found is None else {
                "firstSize": sizes[found], "previousSize": sizes[found - 1] if found else None,
                "confirmingSize": sizes[found + 1],
                "laterFailures": [size for size, qualifies in zip(sizes[found:], qualifying[found:], strict=True)
                                  if not qualifies],
            }
    return {
        "audit": {"blocks": env["blocks"], "measuredTrials": sum(map(len, trials.values())),
                  "timedBatches": sum(row["totalMs"]["n"] for row in metrics.values()),
                  "coldRequests": sum(map(len, cold.values())),
                  "verifiedCoordinates": sum(row["compared"] for row in correctness.values())},
        "fixtures": fixture, "adapters": adapters, "unsupported": unsupported,
        "cold": cold_metrics, "correctness": dict(correctness), "metrics": metrics,
        "gpuComparisons": comparisons, "gpuCrossover": crossover,
    }


def plot(summary, env, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import NullFormatter

    sizes = env["sizes"]
    profiles = [profile["id"] for profile in env["profiles"]]
    metrics = summary["metrics"]
    fig, axes = plt.subplots(2, len(profiles), figsize=(11, 7.5), squeeze=False, layout="constrained", sharey="row")
    for col, profile in enumerate(profiles):
        for mode in env["modes"]:
            path = f"{profile}/{sizes[0]}/{mode}"
            if path not in metrics:
                continue
            medians = [metrics[f"{profile}/{size}/{mode}"]["totalMs"]["p50"] for size in sizes]
            axes[0, col].plot(sizes, medians, "o--" if mode == "ts64" else "o-", color=COLORS[mode],
                              label=LABELS[mode], markersize=4)
        top = axes[0, col]
        top.set(xscale="log", yscale="log", title=profile.replace("-", " ").capitalize(), ylabel="p50 end to end, ms")
        lower = axes[1, col]
        if summary["gpuComparisons"]:
            pairs = [summary["gpuComparisons"][f"{profile}/{size}"] for size in sizes]
            lower.plot(sizes, [point["medianBestCpuOverGpu"] for point in pairs], "o-", color=COLORS["webgpu"], markersize=4)
            lower.axhline(1.0, color="#666", linewidth=1)
            lower.axhline(1.1, color="#666", linewidth=1, linestyle="--", label="1.10 target")
            threshold = summary["gpuCrossover"][profile]
            if threshold:
                lower.axvline(threshold["firstSize"], color=COLORS["webgpu"], alpha=.4, label="First qualifying size")
            lower.legend(fontsize=8, loc="best")
        else:
            lower.text(.5, .5, "Hardware WebGPU unavailable", ha="center", va="center", transform=lower.transAxes)
        lower.set(xscale="log", yscale="log", xlabel="Samples per batch", ylabel="Best float32 CPU / WebGPU")
        ticks = sizes if len(sizes) <= 6 else [sizes[0], *sizes[2:]]
        for ax in (top, lower):
            ax.set_xticks(ticks, [f"{size:,}" for size in ticks], fontsize=8, rotation=28 if len(ticks) > 6 else 0)
            ax.xaxis.set_minor_formatter(NullFormatter())
            ax.grid(axis="y", alpha=.22)
    axes[0, 0].legend(fontsize=8)
    fig.suptitle("H13 · B-spline evaluation and GPU crossover")
    fig.savefig(output / "comparison.png", dpi=160)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    env_bytes = (args.source / "environment.json").read_bytes()
    build_bytes = (args.source / "build.json").read_bytes()
    source = args.source / "trials.ndjson"
    raw = source.read_bytes() if source.exists() else gzip.decompress((args.source / "trials.ndjson.gz").read_bytes())
    env = json.loads(env_bytes)
    summary = summarize(audit(raw, env, build_bytes), env)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(raw, mtime=0))
    (args.output / "summary.json").write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    if args.plot:
        plot(summary, env, args.output)
    print(json.dumps({**summary["audit"], "gpuCrossover": summary["gpuCrossover"]}, indent=2))


if __name__ == "__main__":
    main()
