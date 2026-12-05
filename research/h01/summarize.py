"""Check H01 evidence, calculate paired speedups and plot the measured workload matrix."""

import argparse
import gzip
import json
from collections import Counter
from pathlib import Path
from statistics import median


def workload(row):
    sample = row["sample"]
    return sample["fixture"], sample["side"], sample["count"], sample["seed"]


def mode(row):
    return row["backend"], row["workers"]


def load(folder):
    environment = json.loads((folder / "environment.json").read_text(encoding="utf-8"))
    raw = folder / "trials.ndjson"
    if raw.exists():
        rows = raw.read_text(encoding="utf-8")
    else:
        with gzip.open(raw.with_suffix(".ndjson.gz"), "rt", encoding="utf-8") as stream:
            rows = stream.read()
    return environment, [json.loads(line) for line in rows.splitlines() if line]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verified_rows(environment, rows):
    workloads = [workload({"sample": sample}) for sample in environment["matrix"]]
    modes = list(map(mode, environment["modes"]))
    reps = range(1, environment["repeats"] + 1)
    counts = Counter(row["phase"] for row in rows)
    require(
        counts
        == {
            "steady": len(workloads) * len(modes) * len(reps),
            "cold": len(modes) * len(reps),
            "gate": len(modes) * len(environment["gates"]),
        },
        f"Missing or failing trials: {counts}",
    )
    for row in rows:
        _, _, count, _ = workload(row)
        backend, workers = mode(row)
        valid_pool = (
            row["seen"] >= workers if backend == "arv" else row["seen"] == workers
        )
        require(row["correctness"] == "pass" and valid_pool, f"Incorrect row: {row}")
        require(row["e2eMs"] > 0 and row["kernelSpanMs"] >= 0, f"Bad timing: {row}")
        active = min(workers, count) if backend != "seq" else 1
        require(len(row["ranges"]) == active, f"Bad worker ranges: {row}")
        for i, entry in enumerate(row["ranges"]):
            start = i * count // active
            end = (i + 1) * count // active
            require(
                (entry["offset"], entry["count"]) == (start, end - start),
                f"Bad chunk coverage: {row}",
            )
    steady = {
        (workload(row), mode(row), row["repetition"]): row
        for row in rows
        if row["phase"] == "steady"
    }
    expected = {
        (case, variant, rep) for case in workloads for variant in modes for rep in reps
    }
    require(
        steady.keys() == expected and len(steady) == counts["steady"],
        "Invalid steady-state matrix",
    )
    cold = {
        (mode(row), row["repetition"]): row for row in rows if row["phase"] == "cold"
    }
    require(
        cold.keys() == {(variant, rep) for variant in modes for rep in reps},
        "Invalid cold matrix",
    )
    require(
        all(
            row["isolated"]
            and row["readyMs"] >= 0
            and workload(row) == workload({"sample": environment["coldSample"]})
            for row in cold.values()
        ),
        "Invalid cold environment",
    )
    gates = {
        (workload(row), mode(row), row["repetition"])
        for row in rows
        if row["phase"] == "gate"
    }
    require(
        gates
        == {
            (workload({"sample": sample}), variant, 1)
            for sample in environment["gates"]
            for variant in modes
        },
        "Invalid correctness gate matrix",
    )
    for (case, variant, rep), row in steady.items():
        baseline = steady[(case, ("seq", 0), rep)]
        require(
            row["live"] == row["seen"]
            and row["numericBytes"] == baseline["numericBytes"]
            and row["quads"] == baseline["quads"],
            f"Changed worker count or output footprint in {case}, {variant}, {rep}",
        )
    return steady, cold, workloads, modes, reps


def summary(environment, rows):
    steady, cold, workloads, modes, reps = verified_rows(environment, rows)
    cells = []
    for case in workloads:
        fixture, side, count, seed = case
        baseline = [steady[(case, ("seq", 0), rep)]["e2eMs"] for rep in reps]
        for backend, workers in modes:
            trials = [steady[(case, (backend, workers), rep)] for rep in reps]
            elapsed = [row["e2eMs"] for row in trials]
            paired = [ref / value for ref, value in zip(baseline, elapsed, strict=True)]
            native = (
                [steady[(case, ("native", workers), rep)]["e2eMs"] for rep in reps]
                if backend == "arv"
                else None
            )
            native_paired = (
                [ref / value for ref, value in zip(native, elapsed, strict=True)]
                if native
                else None
            )
            own = (
                [steady[(case, (backend, 1), rep)]["e2eMs"] for rep in reps]
                if (backend, 1) in modes
                else None
            )
            scaling = (
                median(ref / value for ref, value in zip(own, elapsed, strict=True))
                if own
                else None
            )
            concurrent = [
                max(
                    sum(
                        entry["started"] <= first["started"] < entry["ended"]
                        for entry in row["ranges"]
                    )
                    for first in row["ranges"]
                )
                for row in trials
            ]
            cells.append(
                {
                    "fixture": fixture,
                    "side": side,
                    "count": count,
                    "seed": seed,
                    "backend": backend,
                    "workers": workers,
                    "medianMs": median(elapsed),
                    "minMs": min(elapsed),
                    "maxMs": max(elapsed),
                    "objectsPerSecond": 1000 * count / median(elapsed),
                    "pairedSpeedup": median(paired),
                    "winningRepeats": sum(value > 1 for value in paired),
                    "nativeSpeedup": median(native_paired) if native_paired else None,
                    "nativeWinningRepeats": sum(value > 1 for value in native_paired)
                    if native_paired
                    else None,
                    "scaling": scaling,
                    "efficiency": scaling / workers if scaling is not None else None,
                    "liveMin": min(row["live"] for row in trials),
                    "liveMax": max(row["live"] for row in trials),
                    "kernelConcurrencyMedian": median(concurrent),
                    "kernelSpanMs": median(row["kernelSpanMs"] for row in trials),
                    "generationWorkerMs": median(
                        sum(entry["generatedMs"] for entry in row["ranges"])
                        for row in trials
                    ),
                    "numericBytes": trials[0]["numericBytes"],
                    "quads": trials[0]["quads"],
                }
            )
    cold_cells = []
    for backend, workers in modes:
        trials = [cold[((backend, workers), rep)] for rep in reps]
        cold_cells.append(
            {
                "backend": backend,
                "workers": workers,
                "readyMedianMs": median(row["readyMs"] for row in trials),
                "firstMedianMs": median(row["e2eMs"] for row in trials),
                "totalMedianMs": median(
                    row["readyMs"] + row["e2eMs"] for row in trials
                ),
            }
        )
    return {"trials": len(rows), "cells": cells, "cold": cold_cells}


def plot(cells, destination):
    import matplotlib.pyplot as plt

    figure, axes = plt.subplots(3, 2, figsize=(10.5, 10), layout="constrained")
    figure.suptitle(
        "Voxkera H01  ·  Full mesh returned to the browser page", weight="bold"
    )
    variants = [
        (("arv", 2), "ARV · 2 jobs", "#72859f"),
        (("arv", 4), "ARV · 4 jobs", "#276677"),
        (("arv", 8), "ARV · 8 jobs", "#a54925"),
        (("native", 8), "Web Workers · 8 jobs", "#614890"),
    ]
    for axes_item, side in zip(axes.flat, [16, 32, 64]):
        for (backend, workers), label, color in variants:
            series = sorted(
                (
                    row
                    for row in cells
                    if row["fixture"] == "wall"
                    and row["side"] == side
                    and mode(row) == (backend, workers)
                ),
                key=lambda row: row["count"],
            )
            axes_item.plot(
                [row["count"] for row in series],
                [row["pairedSpeedup"] for row in series],
                marker="o",
                markersize=4,
                label=label,
                color=color,
            )
        axes_item.axhline(1, linestyle="--", color="#4c545c", linewidth=1)
        axes_item.set(
            title=f"Masonry {side} × {side} × 4",
            xlabel="Objects per batch",
            ylabel="Speedup over sequential JS",
            xticks=[1, 4, 8, 16],
            ylim=(0, None),
        )
        axes_item.grid(axis="y", alpha=0.22)
    axes.flat[0].legend(frameon=False, fontsize=8)
    comparison = axes.flat[3]
    for fixture, side, count, label, color in [
        ("wall", 64, 16, "Masonry 64 × 64 × 4 · 16", "#a54925"),
        ("mixed", 32, 4, "Mixed 32³ · 4", "#276677"),
        ("solid", 32, 4, "Dense 32³ · 4", "#614890"),
    ]:
        series = sorted(
            (
                row
                for row in cells
                if (row["fixture"], row["side"], row["count"], row["backend"])
                == (fixture, side, count, "arv")
            ),
            key=lambda row: row["workers"],
        )
        comparison.plot(
            [row["workers"] for row in series],
            [row["pairedSpeedup"] for row in series],
            marker="o",
            markersize=4,
            label=label,
            color=color,
        )
    comparison.axhline(1, linestyle="--", color="#4c545c", linewidth=1)
    comparison.set(
        title="ARV by initial pool and job limit",
        xlabel="Initial workers / maximum jobs",
        ylabel="Speedup over sequential JS",
        xticks=[1, 2, 4, 8],
        ylim=(0, None),
    )
    comparison.grid(axis="y", alpha=0.22)
    comparison.legend(frameon=False, fontsize=8)

    totals = [
        (("seq", 0), "Sequential JS", "#4c545c"),
        (("arv", 4), "ARV · 4 jobs", "#276677"),
        (("arv", 8), "ARV · 8 jobs", "#a54925"),
        (("native", 8), "Web Workers · 8 jobs", "#614890"),
    ]
    for chart, field, unit in [
        (axes.flat[4], "medianMs", "Batch latency (ms)"),
        (axes.flat[5], "objectsPerSecond", "Throughput (objects/s)"),
    ]:
        for variant, label, color in totals:
            series = sorted(
                (
                    row
                    for row in cells
                    if row["fixture"] == "wall"
                    and row["side"] == 64
                    and mode(row) == variant
                ),
                key=lambda row: row["count"],
            )
            chart.plot(
                [row["count"] for row in series],
                [row[field] for row in series],
                marker="o",
                markersize=4,
                label=label,
                color=color,
            )
        chart.set(
            title="Masonry 64 × 64 × 4",
            xlabel="Objects per batch",
            ylabel=unit,
            xticks=[1, 4, 8, 16],
            ylim=(0, None),
        )
        chart.grid(axis="y", alpha=0.22)
    axes.flat[5].legend(frameon=False, fontsize=8)
    figure.savefig(destination, dpi=170)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--plot", type=Path)
    args = parser.parse_args()
    result = summary(*load(args.folder))
    print(json.dumps(result, indent=2))
    if args.plot:
        plot(result["cells"], args.plot)


if __name__ == "__main__":
    main()
