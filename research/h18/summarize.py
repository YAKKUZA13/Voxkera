import argparse
from collections import Counter, defaultdict
from functools import lru_cache
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median
import struct


TIMING = (
    "dispatchComputeMs", "kernelMs", "readbackMs", "materializeMs", "totalMs",
)
STARTUP = ("importMs", "instantiateMs", "poolMs", "openWallMs")
TRANSPORT = ("seedMs", "allocateMs", "copyInMs")
NAMES = {
    ("ts", 1): "TypeScript",
    ("sab", 1): "SAB 1",
    ("sab", 4): "SAB 4",
    ("arv", 1): "ARV 1",
    ("arv", 4): "ARV 4",
    ("wasm", 1): "Rust/Wasm",
    ("rayon", 1): "Rayon 1",
    ("rayon", 4): "Rayon 4",
}


def describe(values):
    data = sorted(values)
    return {"n": len(data), "p50": median(data), "p95": data[math.ceil(.95 * len(data)) - 1]}


@lru_cache(maxsize=None)
def oracle_digest(size, seed, rounds):
    modulus = 65536
    position, velocity, bias = 1, 0, 0
    for turn in range(rounds):
        position = position * 109 % modulus
        velocity = (velocity * 109 + 1) % modulus
        bias = (bias * 109 + turn) % modulus
    pack = struct.Struct("<6d").pack
    digest = hashlib.sha256()
    for index in range(size):
        x = (index * 17 + seed * 31) % modulus
        y = (index * 29 + seed * 19) % modulus
        vx = (index + seed) % 17 + 1
        vy = (index * 3 + seed) % 23 + 1
        tx = (position * x + velocity * vx + bias) % modulus
        ty = (position * y + velocity * vy + bias) % modulus
        digest.update(pack(x, y, vx, vy, tx, ty))
    return digest.hexdigest()


def settings(item):
    return item["mode"], item["lanes"], item["size"], item["rounds"]


def valid_timings(row, fields):
    assert all(math.isfinite(row[field]) and row[field] >= 0 for field in fields)


def cold_total(row):
    return row["cold"]["openWallMs"] + row["prep"]["prepareWallMs"] + row["first"]["totalMs"]


def audit(rows, environment, build):
    assert environment["experiment"] == "H18"
    assert build["arvLowering"]["strideBytes"] == 56
    assert build["arvLowering"]["fieldOffsetsBytes"] == [8, 16, 24, 32, 40, 48]
    assert "wasm-bindgen-rayon v1.3.0" in build["rust"] and "wasm-bindgen 0.2.106" in build["rust"]
    assert all("/wasm/" + mode + "/h18_bg.wasm" in build["files"] for mode in ("wasm", "rayon"))
    assert environment["protections"]["isolated"]["isolated"] and not environment["protections"]["plain"]["isolated"]
    assert environment["protections"]["isolated"]["headers"] == {
        "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp",
    }
    assert set(environment["protections"]["plain"]["headers"].values()) == {None}
    assert environment["protections"]["isolated"]["posted"] == "sent"
    assert [(group["mode"], group["lanes"]) for group in environment["groups"]] == list(NAMES)
    sizes = [0, 128, 8192] if environment["smoke"] else [0, 128, 8192, 65536]
    cases = {(size, rounds) for size in sizes for rounds in ([1, 24] if size else [1])}
    assert {(item["size"], item["rounds"]) for item in environment["cases"]} == cases
    grid = {(*backend, *case) for backend in NAMES for case in cases}
    preflight = environment["correctness"]
    assert len(preflight) == len(grid) and {settings(row) for row in preflight} == grid
    for row in preflight:
        mode, lanes, size, rounds = settings(row)
        assert row["verifiedValues"] == size * 6
        assert row["snapshotSha256"] == oracle_digest(size, 41, rounds)
        if mode in ("wasm", "rayon"):
            assert row["poolSize"] == lanes and row["shared"] == (mode == "rayon")
    measurements = defaultdict(list)
    seen = iter(rows)
    blocks, samples, warmup = (environment[name] for name in ("blocks", "samples", "warmup"))
    assert len(environment["order"]) == blocks
    for block, ordering in enumerate(environment["order"]):
        assert len(ordering) == len(grid) and {settings(row) for row in ordering} == grid
        for expected in ordering:
            row = next(seen)
            mode, lanes, size, rounds = settings(row)
            assert row["block"] == block and settings(row) == settings(expected)
            assert row["seed"] == 41 + block * 27
            assert len(row["timings"]) == samples and row["verifiedValues"] == 6 * size * (1 + warmup + samples)
            assert row["first"]["snapshotSha256"] == oracle_digest(size, row["seed"], rounds)
            valid_timings(row, ("pageLoadMs",))
            valid_timings(row["cold"], STARTUP)
            valid_timings(row["prep"], ("prepareWallMs",))
            assert row["cold"]["openWallMs"] + .05 >= sum(row["cold"][field] for field in STARTUP[:-1])
            if mode in ("wasm", "rayon"):
                valid_timings(row["prep"], TRANSPORT)
                assert row["prep"]["prepareWallMs"] + .05 >= sum(row["prep"][field] for field in TRANSPORT)
                assert row["cold"]["poolSize"] == lanes
                assert row["cold"]["shared"] == (mode == "rayon")
            for sample in [row["first"], *row["timings"]]:
                valid_timings(sample, TIMING)
                assert abs(sample["totalMs"] - sample["dispatchComputeMs"] - sample["readbackMs"]) < .001
                assert sample["kernelMs"] <= sample["dispatchComputeMs"] + .05
                assert sample["materializeMs"] <= sample["readbackMs"] + .05
                assert 1 <= sample["active"] <= lanes
                if mode == "sab":
                    assert sample["active"] == lanes and row["pageWorkerPeak"] == lanes
            measurements[mode, lanes, size, rounds].append(row)
    assert next(seen, None) is None
    return measurements


def amortization(alt_first, alt_steady, ref_first, ref_steady):
    if alt_steady > ref_steady:
        return None
    if alt_first < ref_first:
        return 1
    if alt_steady == ref_steady:
        return None
    return math.floor((alt_first - ref_first) / (ref_steady - alt_steady)) + 2


def steady_p50(row):
    return row["steady"]["totalMs"]["p50"]


def cold_p50(row):
    return row["coldRequestMs"]["p50"]


def paired_wins(samples, reference):
    return sum(
        median(item["totalMs"] for item in alt["timings"])
        < median(item["totalMs"] for item in ref["timings"])
        for alt, ref in zip(samples, reference, strict=True)
    )


def summary_for(measurements, environment):
    groups = []
    for (mode, lanes, size, rounds), rows in sorted(measurements.items()):
        resident = [sample for row in rows for sample in row["timings"]]
        result = {
            "mode": mode, "lanes": lanes, "size": size, "rounds": rounds,
            "pageLoadMs": describe(row["pageLoadMs"] for row in rows),
            "coldRequestMs": describe(cold_total(row) for row in rows),
            "startup": {field: describe(row["cold"][field] for row in rows) for field in STARTUP},
            "prepare": {"prepareWallMs": describe(row["prep"]["prepareWallMs"] for row in rows)},
            "first": {field: describe(row["first"][field] for row in rows) for field in TIMING},
            "steady": {field: describe(sample[field] for sample in resident) for field in TIMING},
            "active": dict(sorted(Counter(sample["active"] for sample in resident).items())),
            "pageWorkerPeak": dict(sorted(Counter(row["pageWorkerPeak"] for row in rows).items())),
        }
        if mode in ("wasm", "rayon"):
            result["prepare"].update({field: describe(row["prep"][field] for row in rows) for field in TRANSPORT})
        groups.append(result)
    comparisons = []
    for config in environment["cases"]:
        size, rounds = config["size"], config["rounds"]
        rows = [row for row in groups if (row["size"], row["rounds"]) == (size, rounds)]
        baseline = next(row for row in rows if row["mode"] == "ts")
        fastest_js = min((row for row in rows if row["mode"] in ("ts", "sab", "arv")), key=steady_p50)
        single_wasm = next(row for row in rows if row["mode"] == "wasm")
        for row in rows:
            mode, lanes = row["mode"], row["lanes"]
            if mode not in ("wasm", "rayon"):
                continue
            sample_rows = measurements[mode, lanes, size, rounds]
            ref_rows = measurements[fastest_js["mode"], fastest_js["lanes"], size, rounds]
            comparison = {
                **config, "mode": mode, "lanes": lanes, "fastestSteadyJs": {
                    "mode": fastest_js["mode"], "lanes": fastest_js["lanes"],
                },
                "warmWinsOverFastestJsBlocks": paired_wins(sample_rows, ref_rows),
                "coldBeatsTs": cold_p50(row) < cold_p50(baseline),
                "coldBeatsFastestSteadyJs": cold_p50(row) < cold_p50(fastest_js),
                "requestsToAmortizeVersusTs": amortization(
                    cold_p50(row), steady_p50(row), cold_p50(baseline), steady_p50(baseline),
                ),
                "requestsToAmortizeVersusFastestJs": amortization(
                    cold_p50(row), steady_p50(row), cold_p50(fastest_js), steady_p50(fastest_js),
                ),
            }
            if mode == "rayon":
                comparison["warmWinsOverSingleWasmBlocks"] = paired_wins(
                    sample_rows, measurements["wasm", 1, size, rounds],
                )
                comparison["requestsToAmortizeVersusSingleWasm"] = amortization(
                    cold_p50(row), steady_p50(row), cold_p50(single_wasm), steady_p50(single_wasm),
                )
            comparisons.append(comparison)
    return groups, comparisons


def plot(groups, destination):
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(1, 2, figsize=(11, 5), layout="constrained", sharey=True)
    sizes = sorted({row["size"] for row in groups if row["rounds"] == 24})
    panels = ((steady_p50, "Warm, resident input"), (cold_p50, "First request"))
    for (mode, lanes), name in NAMES.items():
        rows = sorted(
            (row for row in groups if (row["mode"], row["lanes"], row["rounds"]) == (mode, lanes, 24)),
            key=lambda row: row["size"],
        )
        for axis, (metric, _) in zip(axes, panels, strict=True):
            axis.plot(sizes, [metric(row) for row in rows], marker="o", label=name)
    for axis, (_, title) in zip(axes, panels, strict=True):
        axis.set(title=title, xscale="log", yscale="log", xlabel="Records per batch")
        axis.set_xticks(sizes, [f"{size:,}" for size in sizes])
        axis.grid(alpha=.22)
    axes[0].set_ylabel("Median request latency (ms)")
    axes[1].legend(fontsize=8, loc="best")
    fig.suptitle("H18 · H10 integer kernel, 24 rounds per coordinate")
    fig.savefig(destination / "latency.png", dpi=150)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description="Audit H18 and derive the summary from the raw archive.")
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    env_bytes = (args.input / "environment.json").read_bytes()
    build_bytes = (args.input / "build.json").read_bytes()
    environment = json.loads(env_bytes)
    build = json.loads(build_bytes)
    assert hashlib.sha256(build_bytes).hexdigest() == environment["buildSha256"]
    plain = args.input / "trials.ndjson"
    data = plain.read_bytes() if plain.exists() else gzip.decompress((args.input / "trials.ndjson.gz").read_bytes())
    rows = [json.loads(line) for line in data.splitlines()]
    measurements = audit(rows, environment, build)
    groups, comparisons = summary_for(measurements, environment)
    summary = {
        "environmentSha256": hashlib.sha256(env_bytes).hexdigest(),
        "trialsSha256": hashlib.sha256(data).hexdigest(),
        "blocks": environment["blocks"], "measuredBatches": sum(len(row["timings"]) for row in rows),
        "timedScenarios": len(rows), "preflightSnapshots": len(environment["correctness"]),
        "verifiedValues": sum(row["verifiedValues"] for row in [*rows, *environment["correctness"]]),
        "groups": groups, "amortization": comparisons,
    }
    (args.output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8", newline="\n")
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(data, mtime=0))
    if args.plot:
        plot(groups, args.output)
    print(f"H18 audit passed: {summary['measuredBatches']} batches, {summary['verifiedValues']} checked values")


if __name__ == "__main__":
    main()
