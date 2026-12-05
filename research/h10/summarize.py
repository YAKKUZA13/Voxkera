import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median

MODES = ("sab", "padded", "arv")
LABELS = {"sab": "Tight SAB", "padded": "Padded SAB", "arv": "ARV threads"}
COLORS = {"sab": "#2563eb", "padded": "#64748b", "arv": "#087f5b"}
STAGES = ("typescript", "arv-checker", "runtime-error", "wrong-output", "survived")


def describe(values):
    data = sorted(values)
    return {
        "n": len(data), "p50": median(data),
        "p95": data[math.ceil(.95 * len(data)) - 1],
        "p99": data[math.ceil(.99 * len(data)) - 1], "max": data[-1],
    }


def audit(raw, env, build_bytes):
    assert hashlib.sha256(build_bytes).hexdigest() == env["buildSha256"]
    build = json.loads(build_bytes)
    assert build["arvLowering"]["strideBytes"] == 56
    assert build["arvLowering"]["fieldOffsetsBytes"] == list(range(8, 56, 8))
    assert len(build["compiler"]) == 14
    assert {(row["mode"], row["block"]) for row in build["compiler"]} == {
        (mode, block) for mode in ("sab", "arv") for block in range(7)
    }
    diagnostics = build["mutations"]
    assert len(diagnostics) == 20
    rows = [json.loads(line) for line in raw.splitlines() if line]
    read = iter(rows)
    case_results = []
    opens = {}
    measurements = defaultdict(dict)
    for definition in diagnostics:
        row = next(read)
        assert row["phase"] == "case" and all(row[name] == definition[name] for name in ("id", "mode"))
        if definition["plain"]:
            assert row["status"] == "typescript" and definition["file"] is None
        elif definition["extra"]:
            assert row["status"] == "arv-checker" and definition["file"] is None and row["mode"] == "arv"
        else:
            assert definition["file"] in build["files"]
            if row["status"] == "runtime-error":
                assert row["error"]["name"] and row["error"]["message"]
            else:
                matched = row["value"] == definition["expected"]
                expected_status = ("ok" if definition["control"] else "survived") if matched else "wrong-output"
                assert row["status"] == expected_status
        assert (row["status"] == "ok") == definition["control"]
        case_results.append({**definition, **row})
    assert len(env["order"]) == env["blocks"]
    for block, groups in enumerate(env["order"]):
        assert len(groups) == len(env["modes"]) * len(env["laneCounts"])
        assert {(group["mode"], group["lanes"]) for group in groups} == {
            (mode, lanes) for mode in env["modes"] for lanes in env["laneCounts"]
        }
        for group in groups:
            key = (group["mode"], group["lanes"], block)
            mode, lanes, _ = key
            ready = next(read)
            assert ready["phase"] == "open" and (ready["mode"], ready["lanes"], ready["block"]) == key
            assert all(math.isfinite(ready[field]) and ready[field] >= 0 for field in ("pageLoadMs", "importMs", "poolMs"))
            opens[key] = ready
            actual = group["cases"]
            assert sorted((c["size"], c["rounds"]) for c in actual) == sorted(
                (c["size"], c["rounds"]) for c in env["configurations"]
            )
            for condition in actual:
                row = next(read)
                assert row["phase"] == "trial" and (row["mode"], row["lanes"], row["block"]) == key
                assert all(row[field] == value for field, value in condition.items())
                assert row["seed"] == 41 + block * 27 and row["verifiedValues"] == 6 * row["size"]
                assert math.isfinite(row["setupMs"]) and row["setupMs"] >= 0
                assert len(row["timings"]) == env["samples"]
                assert 1 <= row["minActive"] <= row["maxActive"] <= lanes <= row["workerPeak"]
                if mode != "arv":
                    assert row["minActive"] == row["maxActive"] == row["workerPeak"] == lanes
                for wall, kernel, workers in [row["first"], *row["timings"]]:
                    assert math.isfinite(wall) and math.isfinite(kernel) and 0 <= kernel <= wall + .025
                    assert row["minActive"] <= workers <= row["maxActive"]
                measurements[(mode, lanes, row["size"], row["rounds"])][block] = row
    assert next(read, None) is None
    return build, case_results, opens, measurements


def package_size(build, mode):
    common = ("src/work.js",)
    keys = common + (("src/arv.js",) if mode == "arv" else ("src/sab.js", "src/sab-worker.js"))
    files = [desc for name, desc in build["files"].items() if name in keys or (mode == "arv" and name.startswith("runtime/"))]
    return {"modules": len(files), "bytes": sum(f["bytes"] for f in files), "gzipBytes": sum(f["gzipBytes"] for f in files)}


def summarize(build, cases, opens, measurements, env):
    data = {}
    for key, blocks in sorted(measurements.items()):
        mode, lanes, size, rounds = key
        assert len(blocks) == env["blocks"]
        times = [sample for row in blocks.values() for sample in row["timings"]]
        wall = describe([t[0] for t in times])
        data["/".join(map(str, key))] = {
            "endToEndMs": wall,
            "kernelMaxMs": describe([t[1] for t in times]),
            "firstMs": describe([row["first"][0] for row in blocks.values()]),
            "setupMs": describe([row["setupMs"] for row in blocks.values()]),
            "recordsPerSecondAtP50": size * 1000 / wall["p50"] if size and wall["p50"] else None,
            "distinctWorkers": dict(sorted(Counter(t[2] for t in times).items())),
            "workerPoolPeaks": sorted({row["workerPeak"] for row in blocks.values()}),
            "blocks": [{"block": block, "endToEndMs": describe([t[0] for t in row["timings"]]),
                        "kernelMaxMs": describe([t[1] for t in row["timings"]])} for block, row in blocks.items()],
        }
    comparisons = {}
    for lanes in env["laneCounts"]:
        for condition in env["configurations"]:
            size, rounds = condition["size"], condition["rounds"]
            pairs = {}
            for left, right in (("arv", "sab"), ("arv", "padded"), ("padded", "sab")):
                a = data[f"{left}/{lanes}/{size}/{rounds}"]
                b = data[f"{right}/{lanes}/{size}/{rounds}"]
                rats = [row["endToEndMs"]["p50"] / baseline["endToEndMs"]["p50"]
                        for row, baseline in zip(a["blocks"], b["blocks"], strict=True)]
                pairs[f"{left}/{right}"] = {"median": median(rats), "min": min(rats), "max": max(rats),
                                            "leftFasterBlocks": sum(r < 1 for r in rats), "ratios": rats}
            comparisons[f"{lanes}/{size}/{rounds}"] = pairs
    groups = defaultdict(list)
    for (mode, lanes, _), row in opens.items():
        groups[(mode, lanes)].append(row)
    startup = {
        f"{mode}/{lanes}": {field: describe([row[field] for row in rows]) for field in ("pageLoadMs", "importMs", "poolMs")}
        for (mode, lanes), rows in groups.items()
    }
    counts = {
        mode: {stage: sum(row["status"] == stage for row in cases if row["mode"] == mode and not row["control"]) for stage in STAGES}
        for mode in ("sab", "arv")
    }
    compiler = {
        mode: describe([row["elapsedMs"] for row in build["compiler"] if row["mode"] == mode]) for mode in ("sab", "arv")
    }
    return {
        "audit": {"blocks": env["blocks"], "browserContexts": len(opens) + 1, "trials": len(measurements) * env["blocks"],
                  "timedBatches": sum(row["endToEndMs"]["n"] for row in data.values()), "diagnosticPrograms": len(cases),
                  "verifiedSnapshotValues": sum(row["verifiedValues"] for block in measurements.values() for row in block.values())},
        "integration": {**build["integrated"], "compilerMs": compiler,
                         "shippedUnminified": {mode: package_size(build, mode) for mode in ("sab", "arv")}},
        "diagnostics": counts, "cases": cases, "startup": startup, "measurements": data, "pairwise": comparisons,
    }


def plot(summary, env, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FixedLocator

    grid = summary["measurements"]
    lanes = env["laneCounts"]
    sizes = [c["size"] for c in env["configurations"] if c["rounds"] == 1]
    fig, axes = plt.subplots(2, len(lanes), figsize=(12, 7.5), squeeze=False, layout="constrained", sharey="row")
    for col, workers in enumerate(lanes):
        for row, rounds in enumerate((1, 24)):
            ax = axes[row][col]
            actual = [size for size in sizes if size or rounds == 1]
            x = list(range(len(actual)))
            for mode in MODES:
                values = [grid[f"{mode}/{workers}/{size}/{rounds}"]["endToEndMs"]["p50"] for size in actual]
                ax.plot(x, values, color=COLORS[mode], marker="o", markersize=4, linewidth=1.6, label=LABELS[mode])
            lane_text = "1 lane" if workers == 1 else f"{workers} lanes"
            round_text = "1 round" if rounds == 1 else f"{rounds} rounds"
            ax.set(yscale="log", title=f"{lane_text} · {round_text} per coordinate", ylabel="Batch latency p50, ms")
            ax.set_xticks(x, ["0 (dispatch)" if size == 0 else f"{size:,}" for size in actual])
            ax.set_xlabel("Records")
            ax.grid(axis="y", alpha=.22)
    axes[0][0].legend(fontsize=9)
    fig.suptitle("H10 · End-to-end latency in the persistent pool")
    fig.savefig(output / "latency.png", dpi=160)
    plt.close(fig)

    figures, axes = plt.subplots(1, 3, figsize=(12, 4.1), layout="constrained")
    integ = summary["integration"]
    backend = [integ["sabBackendLoc"], integ["arvBackendLoc"]]
    colors = [COLORS["sab"], COLORS["arv"]]
    tags = ["SAB", "ARV"]
    axes[0].bar(tags, backend, color=colors, label="Backend")
    axes[0].bar(tags, [0, integ["arvStaticAdapterLoc"]], bottom=backend, color="#a7cfbe", label="ARV build adapter")
    axes[0].set(title="Application and adapter code", ylabel="Counted source lines", ylim=(0, 115))
    axes[0].legend(fontsize=8, loc="upper right")
    times = [integ["compilerMs"][mode]["p50"] for mode in ("sab", "arv")]
    axes[1].bar(tags, times, color=colors)
    axes[1].set(title="Type checking and lowering", ylabel="Median ms")
    base = [0, 0]
    for stage, name, color in zip(STAGES, ("TypeScript", "ARV checker", "Runtime error", "Wrong output", "Survived"),
                                  ("#3b82f6", "#087f5b", "#f0a36a", "#c1779a", "#94a3b8"), strict=True):
        counts = [summary["diagnostics"][mode][stage] for mode in ("sab", "arv")]
        axes[2].bar(tags, counts, bottom=base, label=name, color=color)
        base = [old + count for old, count in zip(base, counts, strict=True)]
    axes[2].set(title="First detection of seeded defects", ylabel="Defects", ylim=(0, 8.5))
    axes[2].yaxis.set_major_locator(FixedLocator(range(9)))
    axes[2].legend(fontsize=7.5, loc="lower left", bbox_to_anchor=(0, 1.14), ncols=2)
    for ax in axes:
        ax.grid(axis="y", alpha=.18)
        ax.set_axisbelow(True)
    figures.savefig(output / "integration.png", dpi=160)
    plt.close(figures)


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
    summary = summarize(*audit(raw, env, build_bytes), env)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(raw, mtime=0))
    (args.output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    if args.plot:
        plot(summary, env, args.output)
    print(json.dumps(summary["audit"], indent=2))


if __name__ == "__main__":
    main()
