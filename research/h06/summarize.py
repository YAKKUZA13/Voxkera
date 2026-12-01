import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median

LAYOUT = {"rowStride": 24, "rowOffsets": [8, 16], "linkStride": 16, "linkOffset": 8, "numberStride": 8}
COMPARISONS = (("erased", "compiled"), ("compiled", "typed"), ("erased", "typed"))


def key(sample):
    return tuple(sorted(sample.items()))


def validate(raw, env, build_bytes):
    if hashlib.sha256(build_bytes).hexdigest() != env["buildSha256"]:
        raise ValueError("Build manifest hash does not match the run")
    rows = [json.loads(line) for line in raw.splitlines() if line]
    blocks = range(1, env["repetitions"] + 1)
    modes = {(block, mode) for block in blocks for mode in env["modes"]}
    ready = {}
    complete = set()
    measured = {}
    digests = defaultdict(set)
    for row in rows:
        mode = (row["block"], row["mode"])
        if row["status"] != "pass" or mode not in modes or mode in complete:
            raise ValueError(f"Unexpected run row: {row}")
        phase = row["phase"]
        if phase == "open":
            if (
                mode in ready or row["layout"] != LAYOUT
                or any(not math.isfinite(row[name]) or row[name] <= 0 for name in ("importMs", "fixtureMs"))
            ):
                raise ValueError(f"Invalid readiness or layout: {mode}")
            ready[mode] = row
            continue
        if mode not in ready:
            raise ValueError(f"No validated layout: {mode}")
        if phase == "complete":
            complete.add(mode)
            continue
        sample = row["sample"]
        identity = (*mode, phase, key(sample))
        trials = env["trials"] if phase == "steady" else 1
        if (
            phase not in ("steady", "gate") or identity in measured
            or len(row["timings"]) != (trials if phase == "steady" else 0)
            or row["verifiedValues"] != trials * (sample["count"] + 1) * 4
            or not math.isfinite(row["output"])
            or not all(math.isfinite(value) and value >= 0 for value in row["timings"])
            or (not env["smoke"] and any(value == 0 for value in row["timings"]))
        ):
            raise ValueError(f"Invalid observation: {identity}")
        measured[identity] = row
        digests[row["block"], phase, key(sample)].add((row["digest"], row["output"]))
    expected = {
        (*mode, phase, key(sample))
        for mode in modes
        for phase, samples in (("steady", env["matrix"]), ("gate", env["gates"][mode[0] - 1]))
        for sample in samples
    }
    if complete != modes or measured.keys() != expected:
        raise ValueError("The benchmark matrix is incomplete")
    if any(len(values) != 1 for values in digests.values()):
        raise ValueError("Execution modes disagree on an equivalent result")
    audit = {
        "rawRows": len(rows),
        "completedModes": len(complete),
        "verifiedValues": sum(row["verifiedValues"] for row in measured.values()),
        "differentialExecutions": sum(row["phase"] == "gate" for row in measured.values()),
        "steadyTimings": sum(len(row["timings"]) for row in measured.values()),
    }
    return measured, ready, audit


def describe(values):
    return {"median": median(values), "min": min(values), "max": max(values), "n": len(values)}


def paired(before, after, env):
    ratios = [a / b if b else None for a, b in zip(before, after)]
    if None in ratios:
        return {"pairs": ratios, "median": None, "decision": "mixed"}
    result = describe(ratios)
    faster = sum(value > 1 for value in ratios)
    slower = sum(value < 1 for value in ratios)
    threshold = env["threshold"]
    decision = "mixed"
    if result["median"] >= threshold["speedup"] and faster >= threshold["winningBlocks"]:
        decision = "denominator"
    if result["median"] <= 1 / threshold["speedup"] and slower >= threshold["winningBlocks"]:
        decision = "numerator"
    return {**result, "pairs": ratios, "denominatorWins": faster, "numeratorWins": slower, "decision": decision}


def summarize(measured, ready, audit, env, build):
    blocks = range(1, env["repetitions"] + 1)
    cells = []
    by_case = {}
    for sample in env["matrix"]:
        work = sample["count"] * sample["passes"]
        metrics = {}
        for mode in env["modes"]:
            groups = [measured[block, mode, "steady", key(sample)]["timings"] for block in blocks]
            durations = describe([duration for group in groups for duration in group])
            metrics[mode] = {
                **durations,
                "blockMedians": [median(group) for group in groups],
                "iterationsPerSecond": work * 1000 / durations["median"] if durations["median"] else None,
            }
        comparisons = {
            f"{numerator}/{denominator}": paired(
                metrics[numerator]["blockMedians"], metrics[denominator]["blockMedians"], env,
            )
            for numerator, denominator in COMPARISONS
        }
        cell = {"sample": sample, "iterations": work, "metricsMs": metrics, "ratios": comparisons}
        cells.append(cell)
        by_case[sample["workload"], sample["count"]] = cell
    constructs = []
    for count, _ in env["sizes"]:
        for before, after in (("boxed-call", "typed-call"), ("typed-call", "walk"), ("nested", "read")):
            ratios = {
                mode: paired(
                    by_case[before, count]["metricsMs"][mode]["blockMedians"],
                    by_case[after, count]["metricsMs"][mode]["blockMedians"],
                    env,
                )
                for mode in env["modes"]
            }
            constructs.append({"count": count, "ratio": f"{before}/{after}", "modes": ratios})

    startup = {
        mode: {metric: describe([ready[block, mode][metric] for block in blocks]) for metric in ("importMs", "fixtureMs")}
        for mode in env["modes"]
    }
    build_times = {
        name: describe([trial[name] for trial in build["buildTrials"]])
        for name in ("compileMs", "compiledEmitMs", "erasedEmitMs")
    }
    sizes = {}
    for name, variant in build["inspections"].items():
        application = [asset for path, asset in variant["assets"].items() if path.startswith("src/")]
        sizes[name] = {
            "kernel": variant["assets"]["src/arv-kernel.js"],
            "applicationBytes": sum(asset["bytes"] for asset in application),
            "applicationGzipBytes": sum(asset["gzipBytes"] for asset in application),
        }
    return {
        "audit": audit, "threshold": env["threshold"], "cells": cells, "constructs": constructs,
        "startup": startup, "buildTimes": build_times, "buildSizes": sizes,
    }


def plot(summary, env, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.colors import TwoSlopeNorm
    from matplotlib.ticker import FixedLocator, FuncFormatter

    labels = {
        "read": "Field read", "write": "Field write", "walk": "Walk and update",
        "nested": "Nested reference", "typed-call": "Typed call", "boxed-call": "Opaque JS call",
        "numbers": "Shared numeric array", "numeric": "Pure numeric loop",
    }
    modes = {"typed": ("Manual TypedArray", "#047857"), "compiled": ("Compiled", "#2563eb"),
             "erased": ("Types erased", "#b45309")}
    cases = {(cell["sample"]["workload"], cell["sample"]["count"]): cell for cell in summary["cells"]}
    counts = [count for count, _ in env["sizes"]]
    workloads = env["workloads"]
    figure, axes = plt.subplots(1, len(counts), figsize=(13, 5), sharex=True, sharey=True, layout="constrained")
    for ax, (count, passes) in zip(axes, env["sizes"]):
        for i, (mode, (label, color)) in enumerate(modes.items()):
            times = [cases[workload, count]["metricsMs"][mode]["median"] for workload in workloads]
            bars = [(j + (i - 1) * 0.24, duration) for j, duration in enumerate(times) if duration > 0]
            if bars:
                ax.barh(*zip(*bars), height=0.22, color=color, label=label)
        ax.set(xscale="log", xlabel="Median kernel latency (ms)", title=f"{count:,} elements × {passes:,} passes")
        ax.set_yticks(range(len(workloads)), [labels[workload] for workload in workloads])
        ax.grid(axis="x", alpha=0.20)
    axes[0].invert_yaxis()
    axes[-1].legend(fontsize=8, loc="lower right")
    figure.suptitle("H06 · Compiler lowering at fixed iteration count")
    figure.savefig(destination / "latency.png", dpi=160)
    plt.close(figure)

    figure, axes = plt.subplots(1, 2, figsize=(10, 5.2), layout="constrained")
    for ax, pair, title in [
        (axes[0], "erased/compiled", "Types erased / compiled"),
        (axes[1], "compiled/typed", "Compiled / manual TypedArray"),
    ]:
        ratios = [[cases[workload, count]["ratios"][pair]["median"] for count in counts] for workload in workloads]
        logs = [[math.log2(ratio) if ratio else math.nan for ratio in row] for row in ratios]
        extent = max([abs(value) for row in logs for value in row if math.isfinite(value)] + [1])
        image = ax.imshow(logs, cmap="RdBu_r", norm=TwoSlopeNorm(vmin=-extent, vcenter=0, vmax=extent), aspect="auto")
        for y, row in enumerate(ratios):
            for x, ratio in enumerate(row):
                value = logs[y][x]
                text = f"{ratio:.2f}×" if ratio is not None else "—"
                color = "#ffffff" if math.isfinite(value) and abs(value / extent) > 0.67 else "#111827"
                ax.text(x, y, text, ha="center", va="center", color=color, fontsize=9)
        ax.set_title(title)
        ax.set_xticks(range(len(counts)), [f"{count:,}" for count in counts])
        ax.set_yticks(range(len(workloads)), [labels[workload] for workload in workloads])
        ax.set_xlabel("Elements")
        colorbar = figure.colorbar(image, ax=ax, shrink=0.8)
        colorbar.locator = FixedLocator([-extent, -extent / 2, 0, extent / 2, extent])
        colorbar.formatter = FuncFormatter(lambda value, _: f"{2 ** value:.2g}×")
        colorbar.update_ticks()
    figure.suptitle("H06 · Paired median latency ratios")
    figure.savefig(destination / "comparison.png", dpi=160)
    plt.close(figure)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    env_bytes = (args.source / "environment.json").read_bytes()
    build_bytes = (args.source / "build.json").read_bytes()
    raw_path = args.source / "trials.ndjson"
    raw = raw_path.read_bytes() if raw_path.exists() else gzip.decompress((args.source / "trials.ndjson.gz").read_bytes())
    env = json.loads(env_bytes)
    summary = summarize(*validate(raw, env, build_bytes), env, json.loads(build_bytes))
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
