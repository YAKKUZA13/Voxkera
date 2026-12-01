import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median

COMPARISONS = (("D", "C"), ("E", "C"), ("F", "C"), ("E", "D"), ("F", "D"))
SPEED_METRICS = ("fullMs", "roundTripMs", "deliveryMs")


def key(sample):
    return tuple(sample[name] for name in ("origin", "bytes", "read", "requests"))


def validate(raw, env, build_bytes):
    if hashlib.sha256(build_bytes).hexdigest() != env["buildSha256"]:
        raise ValueError("Build manifest hash does not match the run")
    rows = [json.loads(line) for line in raw.splitlines() if line]
    blocks = range(1, env["repetitions"] + 1)
    modes = {(block, mode) for block in blocks for mode in env["modes"]}
    complete = {}
    measured = {}
    sequences = defaultdict(int)
    worker_counts = defaultdict(int)
    digests = defaultdict(set)
    for row in rows:
        mode = (row["block"], row["backend"])
        if row["status"] != "pass" or mode not in modes or mode in complete:
            raise ValueError(f"Unexpected run row: {row}")
        phase = row["phase"]
        live, created = row["live"], row["created"]
        if created != live or live < 1 or (mode[1] != "F" and live != 1) or live < worker_counts[mode]:
            raise ValueError(f"Invalid worker lifecycle: {mode}, {phase}")
        worker_counts[mode] = live
        if phase == "complete":
            complete[mode] = row
            continue
        sample = row["sample"]
        measurement = (*mode, phase, key(sample))
        requests = sample["requests"]
        words = 9 if sample["read"] == "probe" else sample["bytes"] // 4
        if (
            measurement in measured or len(row["timings"]) != requests or row["checkedWords"] != words * requests
            or row["detachments"] != (2 * requests if mode[1] == "D" else 0)
            or row["firstSequence"] != sequences[mode] + 1
            or row["lastSequence"] != sequences[mode] + requests
            or not math.isfinite(row["fixtureMs"]) or row["fixtureMs"] < 0
        ):
            raise ValueError(f"Invalid sequence or validation count: {measurement}")
        sequences[mode] = row["lastSequence"]
        if phase == "cold" and any(not math.isfinite(row[name]) or row[name] < 0 for name in ("importMs", "readyMs")):
            raise ValueError(f"Invalid startup times: {measurement}")
        for timing in row["timings"]:
            if len(timing) != len(env["timingColumns"]):
                raise ValueError(f"Invalid timing vector: {measurement}")
            full, prepare, rtt, post, delivery, worker, read, ack = timing
            if (
                any(not math.isfinite(value) or value < 0 for value in (full, prepare, rtt, delivery, worker, read, ack))
                or full <= 0 or rtt <= 0 or abs(full - prepare - rtt) > 0.001
                or abs(rtt - delivery - worker - ack) > 0.05 or read > worker + 0.02
                or (post is None if mode[1] != "F" else post is not None)
                or (post is not None and (not math.isfinite(post) or not 0 <= post <= rtt + 0.02))
            ):
                raise ValueError(f"Inconsistent worker timing: {measurement}, {timing}")
        measured[measurement] = row
        digests[row["block"], phase, key(sample)].add(row["digest"])

    expected_cases = {("cold", key(env["cold"]))}
    expected_cases.update(("warm", key(sample)) for sample in env["warm"])
    for sample in env["matrix"]:
        expected_cases.add(("gate", (sample["origin"], sample["bytes"], "scan", 1)))
        expected_cases.update(
            ("steady", (sample["origin"], sample["bytes"], read, sample["requests"])) for read in sample["reads"]
        )
    expected = {(*mode, phase, case) for mode in modes for phase, case in expected_cases}
    if complete.keys() != modes or measured.keys() != expected:
        raise ValueError("The benchmark matrix is incomplete")
    if any(len(values) != 1 for values in digests.values()):
        raise ValueError("Checksums differ across backends for identical data and sequences")
    return measured, {
        "rawRows": len(rows),
        "completedModes": len(complete),
        "checkedWords": sum(row["checkedWords"] for row in measured.values()),
        "checkedDetachments": sum(row["detachments"] for row in measured.values()),
        "observations": {
            phase: sum(len(row["timings"]) for row in measured.values() if row["phase"] == phase)
            for phase in ("steady", "cold", "warm", "gate")
        },
        "createdWorkersByBlock": {
            mode: [complete[block, mode]["created"] for block in blocks] for mode in env["modes"]
        },
    }


def stats(values):
    if not values or values[0] is None:
        return None
    ordered = sorted(values)
    p95 = None
    if len(ordered) >= 40:
        p95 = ordered[math.ceil(0.95 * len(ordered)) - 1]
    return {"p50": median(ordered), "p95": p95, "min": ordered[0], "max": ordered[-1], "n": len(ordered)}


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
    cols = env["timingColumns"]
    cells = []
    for fixture in env["matrix"]:
        for read in fixture["reads"]:
            sample = {name: fixture[name] for name in ("origin", "bytes", "requests")}
            sample["read"] = read
            metrics = {}
            medians = {}
            for mode in env["modes"]:
                rows = [measured[block, mode, "steady", key(sample)] for block in blocks]
                timings = [timing for row in rows for timing in row["timings"]]
                values = {metric: stats([timing[i] for timing in timings]) for i, metric in enumerate(cols)}
                values["completedMiBPerSecond"] = sample["bytes"] * 1000 / (1024 ** 2 * values["fullMs"]["p50"])
                medians[mode] = {
                    metric: [median(timing[cols.index(metric)] for timing in row["timings"]) for row in rows]
                    for metric in SPEED_METRICS
                }
                metrics[mode] = {**values, "blockMedians": medians[mode]}
            comparisons = {}
            for test, reference in COMPARISONS:
                ratios = {}
                for metric in SPEED_METRICS:
                    speedups = [
                        a / b if b > 0 else None
                        for a, b in zip(medians[reference][metric], medians[test][metric])
                    ]
                    ratios[metric] = {
                        "median": median(speedups) if None not in speedups else None,
                        "winningBlocks": sum(value is not None and value > 1 for value in speedups),
                        "blocks": speedups,
                    }
                comparisons[f"{test}/{reference}"] = ratios
            cells.append({"sample": sample, "metrics": metrics, "comparisons": comparisons})

    crossings = []
    threshold = env["threshold"]
    for origin, read in dict.fromkeys((cell["sample"]["origin"], cell["sample"]["read"]) for cell in cells):
        sweep = sorted(
            (cell for cell in cells if cell["sample"]["origin"] == origin and cell["sample"]["read"] == read),
            key=lambda cell: cell["sample"]["bytes"],
        )
        for test, reference in COMPARISONS:
            pair = f"{test}/{reference}"
            for metric in ("fullMs", "roundTripMs"):
                points = [
                    {"bytes": cell["sample"]["bytes"], **cell["comparisons"][pair][metric]} for cell in sweep
                ]
                crossings.append({
                    "origin": origin, "read": read, "pair": pair, "metric": metric,
                    "practicalCrossover": first_window(
                        points, lambda point: point["median"] >= threshold["speedup"]
                        and point["winningBlocks"] >= threshold["winningBlocks"], threshold["consecutiveSizes"],
                    ),
                })
    cold = {}
    for mode in env["modes"]:
        rows = [measured[block, mode, "cold", key(env["cold"])] for block in blocks]
        cold[mode] = {
            name: stats([row[name] for row in rows]) for name in ("importMs", "readyMs", "fixtureMs")
        }
        cold[mode]["firstFullMs"] = stats([row["timings"][0][0] for row in rows])
    return {"audit": audit, "threshold": threshold, "cells": cells, "crossings": crossings, "cold": cold}


def plot(summary, env, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib.ticker import FixedLocator, FuncFormatter, NullLocator

    def size_label(value, _):
        if value >= 1024 ** 2:
            return f"{value / 1024 ** 2:g} MiB"
        if value >= 1024:
            return f"{value / 1024:g} KiB"
        return f"{value:g} B"

    names = {"C": "Clone", "D": "Transfer", "E": "Native SAB", "F": "ARV SharedArray"}
    colors = {"C": "#b45309", "D": "#2563eb", "E": "#047857", "F": "#9333ea"}

    def panel(ax, origin, read, metric, title):
        cells = sorted(
            (cell for cell in summary["cells"] if cell["sample"]["origin"] == origin and cell["sample"]["read"] == read),
            key=lambda cell: cell["sample"]["bytes"],
        )
        sizes = [cell["sample"]["bytes"] for cell in cells]
        for mode in env["modes"]:
            if metric == "prepareMs" and mode == "C":
                continue
            times = [cell["metrics"][mode][metric]["p50"] for cell in cells]
            points = [(size, time) for size, time in zip(sizes, times) if time > 0]
            if points:
                ax.plot(*zip(*points), marker="o", markersize=4, color=colors[mode], label=names[mode])
        ax.set(xscale="log", yscale="log", xlabel="Logical payload size", ylabel="Median latency (ms)", title=title)
        ticks = sizes[::2] if len(sizes) > 8 else sizes
        ax.xaxis.set_major_locator(FixedLocator(ticks))
        ax.xaxis.set_major_formatter(FuncFormatter(size_label))
        ax.xaxis.set_minor_locator(NullLocator())
        ax.grid(axis="y", alpha=0.25)

    figure, axes = plt.subplots(2, 2, figsize=(12, 8), layout="constrained")
    panel(axes[0][0], "resident", "probe", "fullMs", "Ready buffer · Read 9 words")
    panel(axes[0][1], "resident", "scan", "fullMs", "Ready buffer · Scan all words")
    panel(axes[1][0], "staged", "probe", "fullMs", "Owned source · Read 9 words")
    panel(axes[1][1], "staged", "scan", "fullMs", "Owned source · Scan all words")
    axes[0][0].legend(ncol=2, fontsize=9)
    figure.suptitle("H04 · Binary payload delivery and consumption")
    figure.savefig(destination / "binary.png", dpi=160)
    plt.close(figure)

    figure, axes = plt.subplots(1, 2, figsize=(12, 4), layout="constrained")
    panel(axes[0], "nested", "scan", "fullMs", "Complete request and full scan")
    panel(axes[1], "nested", "scan", "prepareMs", "Packing into a typed buffer")
    axes[0].legend(ncol=2, fontsize=9)
    figure.suptitle("H04 · Nested JS records with the same numeric data")
    figure.savefig(destination / "nested.png", dpi=160)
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
