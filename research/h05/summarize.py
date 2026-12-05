import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median

TIMES = ("kernelMs", "maxRangeMs", "e2eMs", "initializeMs", "verifyMs", "fixtureMs")
RATE_TIMES = ("kernelMs", "e2eMs")
FIELD_ACCESS_BYTES = {"field": 16, "particle": 48, "full": 80}


def sample_key(sample):
    return tuple(sorted(sample.items()))


def ranges_for(sample, workers, line_bytes):
    count = sample["bytes"] // (32 if sample["kind"] == "layout" else 4)
    if sample["kind"] == "counter":
        offset = line_bytes // 8 if sample["placement"] == "compact-shifted" else 0
        spacing = 2 * line_bytes // 4 if sample["placement"] == "padded" else 1
        return [
            (offset + index * spacing, offset + index * spacing + 1, 1)
            for index in range(workers)
        ]
    if sample.get("placement") == "interleaved":
        return [(index, count, workers) for index in range(workers)]
    width = count // workers
    return [(index * width, (index + 1) * width, 1) for index in range(workers)]


def validate(raw, env, build_bytes):
    if hashlib.sha256(build_bytes).hexdigest() != env["buildSha256"]:
        raise ValueError("Build manifest hash does not match the run")
    rows = [json.loads(line) for line in raw.splitlines() if line]
    blocks = range(1, env["repetitions"] + 1)
    modes = {(block, workers) for block in blocks for workers in env["workerCounts"]}
    ready = {}
    complete = set()
    measured = {}
    executors = {}
    digests = defaultdict(set)
    for row in rows:
        mode = (row["block"], row["workers"])
        if row["status"] != "pass" or mode not in modes or mode in complete:
            raise ValueError(f"Unexpected run row: {row}")
        workers = mode[1]
        if row["live"] != workers or row["created"] != workers:
            raise ValueError(f"Invalid fixed pool: {mode}")
        phase = row["phase"]
        if phase == "open":
            if mode in ready or not math.isfinite(row["readyMs"]) or row["readyMs"] <= 0:
                raise ValueError(f"Invalid pool readiness: {mode}")
            ready[mode] = row["readyMs"]
            continue
        if mode not in ready:
            raise ValueError(f"Missing pool readiness: {mode}")
        if phase == "complete":
            complete.add(mode)
            continue
        sample = row["sample"]
        key = (*mode, sample_key(sample))
        actual = [(entry["lo"], entry["hi"], entry["stride"]) for entry in row["ranges"]]
        expected = ranges_for(sample, workers, env["cache"]["lineBytes"])
        ids = tuple(entry["executor"] for entry in row["ranges"])
        if mode not in executors:
            executors[mode] = ids
        count = sample["bytes"] // (32 if sample["kind"] == "layout" else 4)
        inspected = count * (4 if sample["kind"] == "layout" else 1)
        updates = (workers if sample["kind"] == "counter" else count) * sample["steps"]
        if (
            phase != "steady" or key in measured or actual != expected
            or any(not 0 <= lo < hi <= count for lo, hi, _ in actual)
            or len(set(ids)) != workers or ids != executors[mode]
            or row["checked"] != inspected or row["updates"] != updates
            or row["orderBytes"] != (count * 4 if sample.get("order") == "random" else 0)
            or any(not math.isfinite(row[field]) or row[field] < 0 for field in TIMES)
            or row["e2eMs"] <= 0 or row["kernelMs"] <= 0 or row["maxRangeMs"] <= 0
            or row["kernelMs"] > row["e2eMs"] + 0.02
        ):
            raise ValueError(f"Invalid observation: {key}")
        timing = [(entry["start"], entry["durationMs"]) for entry in row["ranges"]]
        if (
            any(not math.isfinite(value) or value < 0 for pair in timing for value in pair)
            or min(start for start, _ in timing) != 0
            or abs(max(start + duration for start, duration in timing) - row["kernelMs"]) > 0.001
            or max(duration for _, duration in timing) != row["maxRangeMs"]
        ):
            raise ValueError(f"Invalid worker clocks: {key}")
        measured[key] = row
        equivalent = (sample["kind"], sample["bytes"], sample["steps"], sample.get("operation"))
        if sample["kind"] == "counter":
            equivalent += (workers,)
        digests[equivalent].add(row["digest"])

    expected_cells = {
        (*mode, sample_key(sample))
        for mode in modes for group in env["matrix"] for sample in group["samples"]
    }
    if complete != modes or measured.keys() != expected_cells:
        raise ValueError("The benchmark matrix is incomplete")
    if any(len(values) != 1 for values in digests.values()):
        raise ValueError("Checksums differ for equivalent outputs")
    audit = {
        "rawRows": len(rows),
        "completedModes": len(complete),
        "steadyRows": len(measured),
        "checkedScalars": sum(row["checked"] for row in measured.values()),
        "observationsByKind": {
            kind: sum(row["sample"]["kind"] == kind for row in measured.values())
            for kind in ("layout", "counter", "array")
        },
    }
    return measured, ready, audit


def describe(values):
    return {"median": median(values), "min": min(values), "max": max(values)}


def paired(before, after, *, factor=1):
    ratios = [factor * a / b for a, b in zip(before, after)]
    return {
        **describe(ratios),
        "pairs": ratios,
        "fasterBlocks": sum(value > 1 for value in ratios),
        "slowerBlocks": sum(value < 1 for value in ratios),
    }


def layout_info(sample, order_bytes):
    if sample["kind"] != "layout":
        return {"elementBytes": 4, "bufferBytes": sample["bytes"]}
    count = sample["bytes"] // 32
    offsets = [0, 8, 16, 24] if sample["layout"] == "aos" else [index * count * 8 for index in range(4)]
    return {
        "entities": count, "precision": "float64", "dataBytes": sample["bytes"],
        "indexWorkingSetBytes": order_bytes, "strideBytes": 32 if sample["layout"] == "aos" else 8,
        "fieldOffsetsBytes": offsets, "paddingBytesPerEntity": 0,
    }


def summarize(measured, ready, audit, env):
    blocks = range(1, env["repetitions"] + 1)
    samples = [sample for group in env["matrix"] for sample in group["samples"]]
    workers = env["workerCounts"]
    cells = {}
    for sample in samples:
        key = sample_key(sample)
        baseline = [measured[block, 1, key] for block in blocks]
        for width in workers:
            rows = [measured[block, width, key] for block in blocks]
            times = {metric: [row[metric] for row in rows] for metric in TIMES}
            values = {metric: describe(times[metric]) for metric in TIMES}
            scaling = {}
            updates = rows[0]["updates"]
            factor = updates / baseline[0]["updates"]
            for metric in RATE_TIMES:
                ratio = paired([row[metric] for row in baseline], times[metric], factor=factor)
                scaling[metric] = {**ratio, "efficiency": ratio["median"] / width}
            logical_access = None
            if sample["kind"] == "layout":
                logical_access = (FIELD_ACCESS_BYTES[sample["operation"]] + (4 if sample["order"] == "random" else 0)) * updates
            storage = layout_info(sample, rows[0]["orderBytes"])
            cells[width, key] = {
                "sample": sample, "workers": width, "updates": updates, "storage": storage,
                "metrics": values, "workerScaling": scaling, "logicalAccessBytes": logical_access,
                "updatesPerSecond": updates * 1000 / values["kernelMs"]["median"],
                "logicalGiBPerSecond": (logical_access * 1000 / values["kernelMs"]["median"] / 1024 ** 3)
                if logical_access is not None else None,
            }

    comparisons = []
    criterion = env["threshold"]
    cases = [
        ("layout", "layout", "aos", "soa"),
        ("counter", "placement", "compact", "padded"),
        ("counter", "placement", "compact-shifted", "padded"),
        ("array", "placement", "interleaved", "contiguous"),
    ]
    for kind, axis, reference, test in cases:
        for before in (sample for sample in samples if sample["kind"] == kind and sample[axis] == reference):
            after = {**before, axis: test}
            a, b = sample_key(before), sample_key(after)
            for width in workers:
                pairs = {}
                for metric in RATE_TIMES:
                    ratios = paired(
                        [measured[block, width, a][metric] for block in blocks],
                        [measured[block, width, b][metric] for block in blocks],
                    )
                    decision = "mixed"
                    if ratios["median"] >= criterion["speedup"] and ratios["fasterBlocks"] >= criterion["winningBlocks"]:
                        decision = test
                    if ratios["median"] <= 1 / criterion["speedup"] and ratios["slowerBlocks"] >= criterion["winningBlocks"]:
                        decision = reference
                    pairs[metric] = {**ratios, "decision": decision}
                comparisons.append({
                    "reference": before, "test": after, "workers": width, "speedup": pairs,
                })
    startup = {
        width: describe([ready[block, width] for block in blocks]) for width in workers
    }
    return {
        "audit": audit, "threshold": criterion, "startupMs": startup,
        "cells": list(cells.values()), "comparisons": comparisons,
    }


def plot(summary, env, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FixedLocator, FuncFormatter, NullLocator

    workers = env["workerCounts"]
    colors = {1: "#64748b", 2: "#2563eb", 4: "#b45309", 8: "#047857"}
    labels = {"field": "One field", "particle": "Position update", "full": "All four fields"}
    figure, axes = plt.subplots(2, 3, figsize=(14, 8), layout="constrained")
    for row, order in enumerate(("sequential", "random")):
        for col, operation in enumerate(labels):
            ax = axes[row][col]
            for width in workers:
                points = sorted(
                    (pair for pair in summary["comparisons"] if pair["reference"]["kind"] == "layout"
                     and pair["reference"]["order"] == order and pair["reference"]["operation"] == operation
                     and pair["workers"] == width),
                    key=lambda pair: pair["reference"]["bytes"],
                )
                sizes = [pair["reference"]["bytes"] / 1024 ** 2 for pair in points]
                ax.plot(
                    sizes, [pair["speedup"]["kernelMs"]["median"] for pair in points], marker="o",
                    color=colors[width], label="1 worker" if width == 1 else f"{width} workers",
                )
            threshold = env["threshold"]["speedup"]
            ax.axhspan(1 / threshold, threshold, color="#e2e8f0", zorder=0)
            ax.axhline(1, color="#64748b", linewidth=1)
            ax.set(
                xscale="log", yscale="log", xlabel="Data (MiB)", ylabel="AoS / SoA kernel time",
                title=f"{labels[operation]} · {order.title()}",
            )
            ax.xaxis.set_major_locator(FixedLocator(sizes))
            ax.xaxis.set_major_formatter(FuncFormatter(lambda value, _: f"{value:g}"))
            ax.xaxis.set_minor_locator(NullLocator())
            ax.grid(axis="y", alpha=0.25)
    axes[0][0].legend(ncol=2, fontsize=8)
    figure.suptitle("H05 · Same data and work in AoS and SoA (higher favors SoA)")
    figure.savefig(destination / "layouts.png", dpi=160)
    plt.close(figure)

    figure, axes = plt.subplots(2, 2, figsize=(11, 8), layout="constrained")
    placement_names = {
        "compact": "Compact", "compact-shifted": "Compact, half-line offset", "padded": "Padded",
        "contiguous": "Contiguous", "interleaved": "Interleaved",
    }
    for row, kind in enumerate(("counter", "array")):
        for col, atomic in enumerate((False, True)):
            ax = axes[row][col]
            cells = [
                cell for cell in summary["cells"] if cell["sample"]["kind"] == kind and cell["sample"]["atomic"] == atomic
            ]
            for index, (size, placement) in enumerate(dict.fromkeys(
                (cell["sample"]["bytes"], cell["sample"]["placement"]) for cell in cells
            )):
                points = sorted(
                    (cell for cell in cells if cell["sample"]["bytes"] == size and cell["sample"]["placement"] == placement),
                    key=lambda cell: cell["workers"],
                )
                name = placement_names[placement]
                if kind == "array":
                    name = f"{name}, {size / 1024 ** 2:g} MiB"
                ax.plot(
                    [cell["workers"] for cell in points], [cell["updatesPerSecond"] / 1e6 for cell in points],
                    marker="o", label=name, linestyle="--" if index % 2 else "-",
                )
            title = "Counters" if kind == "counter" else "Array"
            title += " · Atomics.add" if atomic else " · Plain writes"
            ax.set(xscale="log", yscale="log", xlabel="Workers", ylabel="Million updates/s", title=title)
            ax.xaxis.set_major_locator(FixedLocator(workers))
            ax.xaxis.set_major_formatter(FuncFormatter(lambda value, _: f"{value:g}"))
            ax.xaxis.set_minor_locator(NullLocator())
            ax.grid(axis="y", alpha=0.25)
        axes[row][0].legend(fontsize=8)
    figure.suptitle("H05 · Effect of separating independent writers")
    figure.savefig(destination / "sharing.png", dpi=160)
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
    summary = summarize(*validate(raw, env, build_bytes), env)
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
