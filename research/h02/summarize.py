import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
from random import Random
from statistics import median

METRICS = ("kernelMs", "maxRangeMs", "e2eMs")


def describe(values):
    return {"median": median(values), "min": min(values), "max": max(values)}


def paired(values, threshold=None):
    rng = Random(42)
    estimates = sorted(median(rng.choices(values, k=len(values))) for _ in range(4096))
    low, high = estimates[102], estimates[3993]
    result = {
        **describe(values),
        "bootstrap95": [low, high],
        "pairs": values,
    }
    if threshold is not None:
        result["withinThreshold"] = sum(value <= threshold for value in values)
        result["medianDecision"] = "within" if result["median"] <= threshold else "above"
        result["intervalDecision"] = (
            "within" if high <= threshold else "above" if low > threshold else "overlaps"
        )
    return result


def validate(raw, env, build_bytes):
    if hashlib.sha256(build_bytes).hexdigest() != env["buildSha256"]:
        raise ValueError("Build manifest hash does not match the run")
    rows = [json.loads(line) for line in raw.splitlines() if line]
    accepted = set()
    errors = []
    for row in rows:
        key = (row["repetition"], row["backend"], row["workers"], row["attempt"])
        if row["status"] != "pass":
            errors.append(row)
        if row["phase"] == "complete" and row["status"] == "pass":
            if key in accepted:
                raise ValueError(f"Duplicate completion: {key}")
            accepted.add(key)
    expected_modes = {
        (rep, backend, workers)
        for rep in range(1, env["repeats"] + 1)
        for backend in env["backends"]
        for workers in env["workers"]
    }
    if {key[:3] for key in accepted} != expected_modes or len(accepted) != len(expected_modes):
        raise ValueError("Expected one completed attempt in every repetition, backend and worker count")
    if any((row["repetition"], row["backend"], row["workers"], row["attempt"]) in accepted for row in errors):
        raise ValueError("An accepted attempt contains a failure")
    if any(not row["retry"] for row in errors):
        raise ValueError("A failure other than a worker-count retry requires investigation")

    steady = {}
    cold = {}
    digests = defaultdict(set)
    for row in rows:
        key = (row["repetition"], row["backend"], row["workers"], row["attempt"])
        if key not in accepted or row["phase"] not in ("cold", "steady"):
            continue
        sample = row["sample"]
        count = row["workers"] or 1
        size = sample["size"]
        ranges = row["ranges"]
        if (
            row["status"] != "pass" or row["live"] != row["workers"] or row["seen"] != row["workers"]
            or len(ranges) != count or len({job["id"] for job in ranges}) != count
            or row["checkedFields"] != size * 4 or ranges[0]["lo"] != 0 or ranges[-1]["hi"] != size
            or any(a["hi"] != b["lo"] for a, b in zip(ranges, ranges[1:]))
            or any(job["lo"] >= job["hi"] or job["durationMs"] < 0 for job in ranges)
            or row["layout"]["strideBytes"] != 40 or row["layout"]["offsets"] != [8, 16, 24, 32]
            or row["layout"]["payloadOffset"] % 8 != 0
            or row["layout"]["bufferBytes"] < row["layout"]["payloadOffset"] + size * 40
            or row["e2eMs"] <= 0
            or (row["phase"] == "steady" and any(row[metric] <= 0 for metric in METRICS))
        ):
            raise ValueError(f"Invalid measurements: {key}, {sample}")
        digests[(sample["kernel"], size, sample["steps"])].add(row["digest"])
        if row["phase"] == "cold":
            if sample != env["cold"] or key[:3] in cold:
                raise ValueError(f"Unexpected cold run: {key}, {sample}")
            cold[key[:3]] = row
        else:
            cell = (*key[:3], sample["kernel"], size, sample["steps"])
            if cell in steady:
                raise ValueError(f"Duplicate steady run: {cell}")
            steady[cell] = row
    expected_cells = {
        (*key, kernel, size, steps)
        for key in expected_modes
        for kernel in env["workloads"]
        for size, steps in env["sizes"]
    }
    if set(cold) != expected_modes or set(steady) != expected_cells:
        raise ValueError("The cold or steady matrix is incomplete")
    if any(len(values) != 1 for values in digests.values()):
        raise ValueError("A reference digest differs for identical workloads")
    return steady, cold, {
        "rawRows": len(rows),
        "completedModes": len(accepted),
        "steadyRows": len(steady),
        "coldRows": len(cold),
        "checkedFields": sum(row["checkedFields"] for row in [*steady.values(), *cold.values()]),
        "discardedPassRows": sum(
            row["status"] == "pass"
            and (row["repetition"], row["backend"], row["workers"], row["attempt"]) not in accepted
            for row in rows
        ),
        "errors": dict(Counter(f"{row['backend']}-{row['workers']} {row['status']}" for row in errors)),
    }


def summarize(steady, cold, audit, env):
    repetitions = range(1, env["repeats"] + 1)
    cells = []
    for kernel in env["workloads"]:
        for size, steps in env["sizes"]:
            for workers in env["workers"]:
                samples = {
                    backend: [steady[(rep, backend, workers, kernel, size, steps)] for rep in repetitions]
                    for backend in env["backends"]
                }
                metrics = {
                    backend: {
                        metric: describe([row[metric] for row in rows])
                        for metric in (*METRICS, "fixtureMs", "initializeMs", "verifyMs")
                    }
                    for backend, rows in samples.items()
                }
                for values in metrics.values():
                    values["kernelUpdatesPerSecond"] = size * steps * 1000 / values["kernelMs"]["median"]
                    values["e2eUpdatesPerSecond"] = size * steps * 1000 / values["e2eMs"]["median"]
                comparisons = {}
                for test, reference in [("compiled", "sab"), ("erased", "compiled")]:
                    comparisons[f"{test}/{reference}"] = {
                        metric: paired(
                            [a[metric] / b[metric] for a, b in zip(samples[test], samples[reference])],
                            env["tolerance"] if reference == "sab" else None,
                        )
                        for metric in METRICS
                    }
                scaling = {
                    backend: {
                        metric: paired([
                            steady[(rep, backend, 1, kernel, size, steps)][metric] / row[metric]
                            for rep, row in zip(repetitions, rows)
                        ])
                        for metric in ("kernelMs", "e2eMs")
                    }
                    for backend, rows in samples.items()
                } if workers and 1 in env["workers"] else {}
                for values in scaling.values():
                    for ratio in values.values():
                        ratio["medianEfficiency"] = ratio["median"] / workers
                cells.append({
                    "kernel": kernel, "size": size, "workers": workers, "steps": steps,
                    "workingSetBytes": size * 40, "logicalAccessBytes": size * steps * (24 if kernel == "field" else 48),
                    "metrics": metrics, "ratios": comparisons, "scaling": scaling,
                })
    startup = {
        backend: {
            workers: {
                metric: describe([cold[(rep, backend, workers)][metric] for rep in repetitions])
                for metric in ("importMs", "readyMs", "fixtureMs", "e2eMs", "kernelMs")
            }
            for workers in env["workers"]
        }
        for backend in env["backends"]
    }
    return {"audit": audit, "threshold": env["tolerance"], "cold": startup, "cells": cells}


def plot(summary, env, directory):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FixedLocator, FuncFormatter, NullLocator

    figure, axes = plt.subplots(2, 2, figsize=(11, 7), layout="constrained")
    labels = {"field": "One coordinate", "particles": "Two coordinates"}
    worker_labels = {0: "Main thread", 1: "1 worker"}
    for row, kernel in enumerate(env["workloads"]):
        for col, metric in enumerate(("kernelMs", "e2eMs")):
            ax = axes[row][col]
            for workers in env["workers"]:
                cells = [cell for cell in summary["cells"] if cell["kernel"] == kernel and cell["workers"] == workers]
                ax.plot(
                    [cell["size"] for cell in cells],
                    [cell["ratios"]["compiled/sab"][metric]["median"] for cell in cells],
                    marker="o", label=worker_labels.get(workers, f"{workers} workers"),
                )
            ax.axhline(1, color="#64748b", linewidth=1)
            ax.axhline(env["tolerance"], color="#b45309", linestyle="--", linewidth=1)
            ax.set_title(f"{labels[kernel]} · {'kernel span' if col == 0 else 'end to end'}")
            ax.set(xscale="log", xlabel="Particles", ylabel="ARV / SAB time")
            ax.xaxis.set_major_locator(FixedLocator([size for size, _ in env["sizes"]]))
            ax.xaxis.set_major_formatter(FuncFormatter(
                lambda value, _: f"{value / 1_000_000:g}M" if value >= 1_000_000 else f"{value / 1000:g}k"
            ))
            ax.xaxis.set_minor_locator(NullLocator())
            ax.grid(axis="y", alpha=0.25)
    axes[0][0].legend(ncol=2, fontsize=8)
    axes[0][1].legend(axes[0][1].lines[-2:], ["Equal time", "20% threshold"], fontsize=8)
    figure.suptitle("H02 · Compiled shared structures against matching manual SAB")
    figure.savefig(directory / "comparison.png", dpi=160)
    plt.close(figure)

    if 1 not in env["workers"]:
        return
    figure, axes = plt.subplots(2, 2, figsize=(11, 7), layout="constrained")
    largest = max(size for size, _ in env["sizes"])
    names = {"sab": "Manual SAB", "compiled": "Compiled ARV", "erased": "Types erased"}
    for row, kernel in enumerate(env["workloads"]):
        cells = [cell for cell in summary["cells"] if cell["kernel"] == kernel and cell["size"] == largest]
        for backend in env["backends"]:
            axes[row][0].plot(
                [cell["workers"] for cell in cells], [cell["metrics"][backend]["kernelMs"]["median"] for cell in cells],
                label=names[backend], marker="o",
            )
            threaded = [cell for cell in cells if cell["workers"]]
            axes[row][1].plot(
                [cell["workers"] for cell in threaded],
                [100 * cell["scaling"][backend]["kernelMs"]["medianEfficiency"] for cell in threaded],
                label=names[backend], marker="o",
            )
        axes[row][0].set(yscale="log", ylabel="Kernel span (ms)", title=labels[kernel])
        axes[row][1].set(ylabel="Kernel scaling efficiency (%)", title=labels[kernel])
        for col, ax in enumerate(axes[row]):
            ticks = env["workers"] if col == 0 else env["workers"][1:]
            ax.set(xticks=ticks, xlabel="Workers")
            ax.grid(axis="y", alpha=0.25)
        axes[row][0].set_xticklabels(["Main" if not count else str(count) for count in env["workers"]])
    axes[0][0].legend(fontsize=8)
    figure.suptitle(f"H02 · Scaling at {largest:,} particles")
    figure.savefig(directory / "scaling.png", dpi=160)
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
