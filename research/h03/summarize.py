import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median


def mode_id(row):
    return f"{row['backend']}-{row['workers']}"


def case_id(sample):
    return sample["items"], sample["grain"], sample["skewed"]


def validate(raw, env, build_bytes):
    if hashlib.sha256(build_bytes).hexdigest() != env["buildSha256"]:
        raise ValueError("Build manifest hash does not match the run")
    rows = [json.loads(line) for line in raw.splitlines() if line]
    blocks = range(1, env["repetitions"] + 1)
    modes = {mode_id(mode): mode for mode in env["modes"]}
    complete = {}
    measured = {}
    digests = defaultdict(set)
    for row in rows:
        mode = mode_id(row)
        key = (row["block"], mode)
        if row["status"] != "pass" or row["block"] not in blocks or mode not in modes:
            raise ValueError(f"Unexpected run row: {row}")
        phase = row["phase"]
        width = row["workers"]
        live, created = row["live"], row["created"]
        if (
            (row["backend"] == "seq" and (live or created))
            or (row["backend"] == "native" and (live != width or created != width))
            or (row["backend"] == "arv" and (live < width or live != created or row.get("liveBefore", 0) > live))
            or (row["backend"] == "fresh" and (created % width or live > created))
        ):
            raise ValueError(f"Invalid worker lifecycle: {key}, {phase}")
        if phase == "complete":
            if key in complete:
                raise ValueError(f"Duplicate completion: {key}")
            if row["backend"] == "fresh" and created != width * env["freshRequests"] * len(env["freshCases"]):
                raise ValueError(f"Incomplete fresh-worker count: {key}")
            complete[key] = row
            continue
        requests = {"cold": 1, "steady": env["requests"], "fresh": env["freshRequests"]}[phase]
        group = row["clockGroup"]
        if row["backend"] != "seq" or phase != "steady":
            if group != 1:
                raise ValueError(f"Invalid latency grouping: {key}, {phase}")
        if group not in (1, 4, 16, 128) or row["checked"] != requests * (width or group):
            raise ValueError(f"Invalid number of checked results: {key}, {phase}")
        sample = case_id(row["sample"])
        measurement = (*key, phase, sample)
        if measurement in measured or len(row["timings"]) != requests:
            raise ValueError(f"Duplicate cell or invalid timing count: {measurement}")
        if phase == "cold" and any(not math.isfinite(row[name]) or row[name] < 0 for name in ("importMs", "readyMs")):
            raise ValueError(f"Invalid startup times: {measurement}")
        for timing in row["timings"]:
            if len(timing) != len(env["timingColumns"]) or any(not math.isfinite(value) or value < 0 for value in timing):
                raise ValueError(f"Invalid timing vector: {measurement}")
            total, dispatch, span, join, work, used, spawn = timing
            accounted = dispatch + span + join + spawn
            if (
                accounted > total + 0.05
                or ((row["backend"] == "seq" or phase == "fresh") and total > accounted + 0.05)
                or work > (width or 1) * total + 0.05
                or (row["backend"] != "seq" and total <= 0)
                or (phase == "fresh" and spawn <= 0)
                or (phase != "fresh" and spawn != 0)
                or used != int(used)
                or (row["backend"] == "arv" and not 1 <= used <= width)
                or (row["backend"] != "arv" and used != width)
            ):
                raise ValueError(f"Inconsistent worker timing: {measurement}, {timing}")
        measured[measurement] = row
        digests[phase, sample, requests].add(row["digest"])

    expected_modes = {(block, mode) for block in blocks for mode in modes}
    expected_rows = set()
    for block, mode in expected_modes:
        if modes[mode]["backend"] == "fresh":
            expected_rows.update((block, mode, "fresh", case_id(sample)) for sample in env["freshCases"])
        else:
            expected_rows.add((block, mode, "cold", case_id(env["cold"])))
            expected_rows.update((block, mode, "steady", case_id(sample)) for sample in env["matrix"])
    if complete.keys() != expected_modes or measured.keys() != expected_rows:
        raise ValueError("The benchmark matrix is incomplete")
    if any(len(values) != 1 for values in digests.values()):
        raise ValueError("A checksum differs for identical workloads")
    audit = {
        "rawRows": len(rows),
        "completedModes": len(complete),
        "checkedOutputs": sum(row["checked"] for row in measured.values()),
        "samples": {
            phase: sum(len(row["timings"]) for row in measured.values() if row["phase"] == phase)
            for phase in ("steady", "cold", "fresh")
        },
        "createdWorkersByBlock": {
            mode: [complete[block, mode]["created"] for block in blocks]
            for mode in modes
        },
    }
    return measured, audit


def percentiles(values):
    ordered = sorted(values)
    index = (len(ordered) - 1) * 0.95
    floor = int(index)
    p95 = ordered[floor] + (ordered[math.ceil(index)] - ordered[floor]) * (index - floor)
    return {"p50": median(ordered), "p95": p95, "min": ordered[0], "max": ordered[-1]}


def latency(rows, columns):
    timings = [timing for row in rows for timing in row["timings"]]
    result = {
        metric: percentiles([timing[columns.index(metric)] for timing in timings])
        for metric in ("e2eMs", "dispatchMs", "kernelSpanMs", "joinMs", "spawnMs")
    }
    result["beforeDispatchMs"] = percentiles([
        max(0, total - dispatch - span - join - spawn)
        for total, dispatch, span, join, _, _, spawn in timings
    ])
    return result


def first_window(points, qualifies, count):
    for index in range(len(points) - count + 1):
        if all(qualifies(point) for point in points[index:index + count]):
            return {
                "previous": points[index - 1] if index else None,
                "first": points[index],
                "confirmedAt": points[index + count - 1],
                "violationsAfter": [point for point in points[index + count:] if not qualifies(point)],
            }
    return None


def summarize(measured, audit, env):
    blocks = range(1, env["repetitions"] + 1)
    modes = [mode_id(mode) for mode in env["modes"] if mode["backend"] != "fresh"]
    cols = env["timingColumns"]
    cells = []
    for sample in env["matrix"]:
        item_count, grain, skewed = case_id(sample)
        work = item_count * grain
        metrics = {}
        main_medians = [
            median(timing[0] for timing in measured[block, "seq-0", "steady", case_id(sample)]["timings"])
            for block in blocks
        ]
        for mode in modes:
            rows = [measured[block, mode, "steady", case_id(sample)] for block in blocks]
            width = rows[0]["workers"]
            values = latency(rows, cols)
            block_medians = [median(timing[0] for timing in row["timings"]) for row in rows]
            values["blockMedianE2eMs"] = block_medians
            values["clockGroup"] = rows[0]["clockGroup"]
            values["itemsPerSecond"] = item_count * 1000 / values["e2eMs"]["p50"] if values["e2eMs"]["p50"] else None
            values["iterationsPerSecond"] = work * 1000 / values["e2eMs"]["p50"] if values["e2eMs"]["p50"] else None
            if width:
                speedups = [main / parallel for main, parallel in zip(main_medians, block_medians)]
                values["speedup"] = {
                    "median": median(speedups), "winningBlocks": sum(speedup > 1 for speedup in speedups),
                    "blocks": speedups,
                }
                values["usedWorkers"] = percentiles([timing[5] for row in rows for timing in row["timings"]])
                values["workerSlotBusy"] = percentiles([
                    timing[4] / (width * timing[0]) for row in rows for timing in row["timings"]
                ])
                values["liveWorkers"] = [min(row["liveBefore"] for row in rows), max(row["live"] for row in rows)]
            metrics[mode] = values
        cells.append({"sample": sample, "iterations": work, "metrics": metrics})

    crossings = []
    criterion = env["threshold"]
    for skewed in (False, True):
        for axis, key, fixed in [
            ("grain", "items", env["fixedItems"]),
            ("batch", "grain", env["fixedGrain"]),
        ]:
            sweep = sorted(
                (cell for cell in cells if cell["sample"]["skewed"] == skewed and cell["sample"][key] == fixed),
                key=lambda cell: cell["iterations"],
            )
            for mode in modes[1:]:
                points = [
                    {**cell["sample"], "iterations": cell["iterations"], **cell["metrics"][mode]["speedup"]}
                    for cell in sweep
                ]
                crossings.append({
                    "axis": axis, "skewed": skewed, "mode": mode,
                    "medianCrossover": first_window(points, lambda point: point["median"] > 1, criterion["consecutiveSizes"]),
                    "practicalCrossover": first_window(
                        points, lambda point: point["median"] >= criterion["speedup"]
                        and point["winningBlocks"] >= criterion["winningBlocks"], criterion["consecutiveSizes"],
                    ),
                })

    cold = {}
    for mode in modes:
        rows = [measured[block, mode, "cold", case_id(env["cold"])] for block in blocks]
        cold[mode] = {
            "importMs": percentiles([row["importMs"] for row in rows]),
            "readyMs": percentiles([row["readyMs"] for row in rows]),
            "firstTaskMs": percentiles([row["timings"][0][0] for row in rows]),
            "fromOpenMs": percentiles([row["importMs"] + row["readyMs"] + row["timings"][0][0] for row in rows]),
        }
    fresh = [
        {
            "mode": mode_id(mode), "sample": sample, "iterations": sample["items"] * sample["grain"],
            "latency": latency([measured[block, mode_id(mode), "fresh", case_id(sample)] for block in blocks], cols),
        }
        for mode in env["modes"] if mode["backend"] == "fresh"
        for sample in env["freshCases"]
    ]
    return {"audit": audit, "threshold": criterion, "cells": cells, "crossings": crossings, "cold": cold, "fresh": fresh}


def plot(summary, env, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FuncFormatter

    def iterations(value, _):
        if value >= 1_000_000:
            return f"{value / 1_000_000:g}M"
        if value >= 1_000:
            return f"{value / 1000:g}k"
        return f"{value:g}"

    modes = [
        (mode_id(mode), mode["backend"], mode["workers"])
        for mode in env["modes"] if mode["backend"] in ("arv", "native") and mode["workers"] > 1
    ]
    colors = {2: "#2563eb", 4: "#b45309", 8: "#047857"}
    labels = {"native": "Web Workers", "arv": "ARV"}
    styles = {"native": "-", "arv": "--"}
    figure, axes = plt.subplots(2, 2, figsize=(12, 8), layout="constrained")
    for row, skewed in enumerate((False, True)):
        for col, (dimension, fixed) in enumerate((("items", env["fixedItems"]), ("grain", env["fixedGrain"]))):
            ax = axes[row][col]
            cells = sorted(
                (cell for cell in summary["cells"] if cell["sample"]["skewed"] == skewed
                 and cell["sample"][dimension] == fixed and cell["iterations"] > 0),
                key=lambda cell: cell["iterations"],
            )
            for mode, backend, width in modes:
                ax.plot(
                    [cell["iterations"] for cell in cells],
                    [cell["metrics"][mode]["speedup"]["median"] for cell in cells],
                    label=f"{labels[backend]} · {width}", color=colors[width], linestyle=styles[backend],
                    marker="o", markersize=3,
                )
            ax.axhline(1, color="#64748b", linewidth=1)
            ax.axhline(env["threshold"]["speedup"], color="#9d174d", linewidth=1, linestyle=":")
            workload = "Uneven" if skewed else "Uniform"
            design = f"{fixed} items fixed" if col == 0 else f"{fixed:,} iterations per item fixed"
            ax.set(
                xscale="log", yscale="log", xlabel="Total iterations per request",
                ylabel="Speedup over main thread", title=f"{workload} · {design}",
            )
            ax.xaxis.set_major_formatter(FuncFormatter(iterations))
            ax.grid(axis="y", alpha=0.25)
    axes[0][0].legend(ncol=2, fontsize=8, title="Ranges per request")
    axes[0][1].legend(axes[0][1].lines[-2:], ["Equal latency", "+10% speedup"], fontsize=8)
    figure.suptitle("H03 · Break-even point with pre-started workers")
    figure.savefig(destination / "crossover.png", dpi=160)
    plt.close(figure)

    figure, ax = plt.subplots(figsize=(10, 5), layout="constrained")
    warm = sorted(
        (cell for cell in summary["cells"] if cell["sample"]["items"] == env["fixedItems"]
         and not cell["sample"]["skewed"] and cell["iterations"]),
        key=lambda cell: cell["iterations"],
    )
    for mode, label in [
        ("seq-0", "Main thread"), ("native-4", "Warm · Web Workers, 4 workers"), ("arv-4", "Warm · ARV, 4 ranges"),
    ]:
        ax.plot(
            [cell["iterations"] for cell in warm],
            [1000 * cell["metrics"][mode]["e2eMs"]["p50"] for cell in warm],
            marker="o", markersize=3, label=label,
        )
    fresh = [row for row in summary["fresh"] if row["mode"] == "fresh-4"]
    ax.scatter(
        [row["iterations"] for row in fresh], [1000 * row["latency"]["e2eMs"]["p50"] for row in fresh],
        marker="D", label="Fresh · Web Workers, 4 workers",
    )
    ax.set(
        xscale="log", yscale="log", xlabel="Total iterations per request", ylabel="Median latency (µs)",
        title=f"H03 · End-to-end latency for {env['fixedItems']} uniform items",
    )
    ax.xaxis.set_major_formatter(FuncFormatter(iterations))
    ax.grid(axis="y", alpha=0.25)
    ax.legend()
    figure.savefig(destination / "latency.png", dpi=160)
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
