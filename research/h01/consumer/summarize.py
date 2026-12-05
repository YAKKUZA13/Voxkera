"""Audit and summarize the Copper Relay transport and live import experiments."""

import argparse
import gzip
import json
import math
from collections import Counter
from pathlib import Path
from statistics import median


def read_rows(root, filename):
    plain = root / filename
    if plain.exists():
        text = plain.read_text(encoding="utf-8")
    else:
        text = gzip.decompress((root / f"{filename}.gz").read_bytes()).decode()
    return [json.loads(line) for line in text.splitlines() if line]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def percentile(values, q):
    ordered = sorted(values)
    return ordered[math.ceil(len(ordered) * q) - 1]


def timings(rows):
    samples = [row["ms"] for row in rows]
    return {
        "n": len(samples),
        "p50Ms": median(samples),
        "p95Ms": percentile(samples, 0.95),
        "p99Ms": percentile(samples, 0.99),
        "maxMs": max(samples),
        "templateMedianMs": median(row["templateMs"] for row in rows),
        "meshMedianMs": median(row["meshWallMs"] for row in rows),
    }


def transport(root, environment):
    rows = read_rows(root, "transport.ndjson")
    modes = ["C", "D", "F"]
    count = environment["transportRequests"]
    repetitions = range(1, environment["transportRepeats"] + 1)
    require(
        Counter((row["mode"], row["repetition"], row["index"]) for row in rows)
        == {
            (mode, rep, index): 1
            for mode in modes
            for rep in repetitions
            for index in range(count)
        },
        "Incomplete transport matrix",
    )
    result = {}
    for mode in modes:
        group = [row for row in rows if row["mode"] == mode]
        for row in group:
            require(
                row["detached"] is (None if mode == "F" else mode == "D"),
                "Unexpected buffer detach result",
            )
            require(
                all(
                    math.isfinite(row[field]) and row[field] >= 0
                    for field in ("packMs", "deliveryMs", "unpackMs", "totalMs")
                ),
                "Invalid transport timing",
            )
            if mode == "F":
                require(
                    row["bytes"] > 0 and "postMs" not in row, "Missing ARV wire size"
                )
            else:
                require(
                    row["bytes"] is None and row["postMs"] >= 0,
                    "Invalid native post timing",
                )
        metrics = ["packMs", "deliveryMs", "unpackMs", "totalMs", "postMs", "bytes"]
        result[mode] = {
            metric: median(row[metric] for row in group)
            for metric in metrics
            if group[0].get(metric) is not None
        }
        result[mode]["p95TotalMs"] = percentile([row["totalMs"] for row in group], 0.95)
    return result


def summarize(root):
    environment = json.loads((root / "environment.json").read_text(encoding="utf-8"))
    trace = json.loads(gzip.decompress((root / "trace.json.gz").read_bytes()))
    expected_hashes = [environment["hashes"][kind] for kind in ("cell", "owl", "owl")]
    require(
        trace["restartCalls"] == 0 and trace["sharedInstances"] == 3,
        "Unexpected restart or template use",
    )
    require(
        [row["hash"] for row in trace["requests"]] == expected_hashes,
        "Trace has a different production input",
    )
    boot = trace["requests"][1]["parts"]
    owl = trace["requests"][2]["parts"]
    require(
        len(boot) == len(owl) == trace["importedOwl"]["parts"],
        "Missing template meshes in trace",
    )
    require(
        trace["importedOwl"]["status"] == "frame",
        "No frame confirmed after native import",
    )
    for original, imported in zip(boot, owl, strict=True):
        for key in ("name", "voxels", "mesh"):
            require(original[key] == imported[key], f"Trace changed {key} on re-import")
    batches = [
        {
            "hash": row["hash"],
            "request": row["request"],
            "parts": len(row["parts"]),
            "voxels": sum(len(part["voxels"]) for part in row["parts"]),
            "quads": sum(len(part["mesh"]["indices"]) // 6 for part in row["parts"]),
            "numericBytes": 8
            * sum(
                len(array) for part in row["parts"] for array in part["mesh"].values()
            ),
        }
        for row in trace["requests"]
    ]
    transfers = transport(root, environment)
    rows = read_rows(root, "imports.ndjson")
    checks = read_rows(root, "checks.ndjson")
    memory = read_rows(root, "memory.ndjson")
    modes = environment["modes"]
    repetitions = range(1, environment["repeats"] + 1)
    pairs = [(mode, rep) for mode in modes for rep in repetitions]
    require(
        Counter((row["mode"], row["repetition"]) for row in checks)
        == dict.fromkeys(pairs, 1),
        "Incomplete live checks",
    )
    require(
        Counter((row["mode"], row["repetition"], row["index"]) for row in rows)
        == {
            (mode, rep, index): 1
            for mode, rep in pairs
            for index in range(environment["requests"])
        },
        "Incomplete latency matrix",
    )
    for row in rows:
        require(
            row["status"] == "frame" and row["hash"] == environment["hashes"]["owl"],
            "Wrong asset rendered",
        )
        require(
            row["parts"] == len(owl)
            and row["numericBytes"] == batches[-1]["numericBytes"],
            "Wrong live output",
        )
        require(
            row["ms"] > 0 and 0 <= row["meshWallMs"] <= row["templateMs"] <= row["ms"],
            "Invalid live timing",
        )
    for row in checks:
        require(
            row["gpu"] == environment["gpu"], "Renderer changed between live sessions"
        )
        require(
            row["checked"] == len(owl) and row["readyMs"] >= 0,
            "Missing live parity check",
        )
        require(
            row["race"]["stale"]["status"] == "discarded"
            and row["race"]["stale"]["hash"] == environment["hashes"]["older"],
            "Wrong stale outcome",
        )
        require(
            row["race"]["accepted"]["status"] == "frame"
            and row["race"]["accepted"]["hash"] == environment["hashes"]["owl"],
            "Wrong race winner",
        )
        wanted = 0 if row["mode"] == "A" else environment["count"]
        workers = row["liveWorkers"]
        require(
            (workers >= wanted if row["mode"] == "F" else workers == wanted),
            "Unexpected pool size",
        )
    require(
        {(row["mode"], row["repetition"]) for row in memory} == set(pairs),
        "Missing memory session",
    )
    for row in memory:
        stats = row["stats"]
        require(row["phase"] in ("warmup", "steady"), "Unknown memory sampling phase")
        require(
            {"browser", "renderer"}
            <= {proc["type"] for proc in stats if "error" not in proc},
            "Missing browser or renderer memory",
        )
        require(
            row["privateBytes"] == sum(proc.get("privateBytes", 0) for proc in stats),
            "Invalid private commit sum",
        )
        require(
            row["workingSetBytes"]
            == sum(proc.get("workingSetBytes", 0) for proc in stats),
            "Invalid working set sum",
        )
        require(
            0 < row["privateBytes"] <= environment["memoryMax"],
            "Invalid memory sample or exceeded cap",
        )

    by_session = {}
    modes_summary = {}
    for mode in modes:
        selection = [row for row in rows if row["mode"] == mode]
        by_session[mode] = []
        for rep in repetitions:
            samples = [
                row
                for row in memory
                if row["phase"] == "steady"
                and row["mode"] == mode
                and row["repetition"] == rep
            ]
            require(len(samples) >= 1, "Missing steady-state memory sample")
            metrics = timings([row for row in selection if row["repetition"] == rep])
            metrics.update(
                {
                    "memorySamples": len(samples),
                    "privatePeakBytes": max(row["privateBytes"] for row in samples),
                    "workingSetPeakBytes": max(
                        row["workingSetBytes"] for row in samples
                    ),
                    "processReadMisses": sum(
                        "error" in proc for row in samples for proc in row["stats"]
                    ),
                }
            )
            by_session[mode].append(metrics)
        runs = by_session[mode]
        modes_summary[mode] = {
            **timings(selection),
            "observedPrivatePeakMiB": max(run["privatePeakBytes"] for run in runs)
            / 2**20,
            "medianPrivatePeakMiB": median(run["privatePeakBytes"] for run in runs)
            / 2**20,
            "observedWorkingSetPeakMiB": max(run["workingSetPeakBytes"] for run in runs)
            / 2**20,
            "readyMedianMs": median(
                row["readyMs"] for row in checks if row["mode"] == mode
            ),
        }

    limits = environment["thresholds"]
    baseline = modes_summary["A"]["medianPrivatePeakMiB"]
    for mode, summary in modes_summary.items():
        summary["wins"] = sum(
            candidate["p95Ms"] <= ref["p95Ms"] * (1 - limits["improvement"])
            for ref, candidate in zip(by_session["A"], by_session[mode], strict=True)
        )
        summary["additionalPrivateMiB"] = summary["medianPrivatePeakMiB"] - baseline
        summary["withinLatency"] = (
            summary["p95Ms"] <= limits["p95Ms"] and summary["p99Ms"] <= limits["p99Ms"]
        )
        summary["passesReplacementScreen"] = (
            mode != "A"
            and summary["withinLatency"]
            and summary["wins"] >= limits["wins"]
            and summary["additionalPrivateMiB"] <= limits["additionalPrivateMiB"]
        )
    return {
        "trace": batches,
        "transport": transfers,
        "imports": modes_summary,
        "sessions": by_session,
        "checks": checks,
    }


def plot(result, destination):
    import matplotlib.pyplot as plt
    from matplotlib.patches import Patch

    figure, axes = plt.subplots(1, 2, figsize=(10.2, 4.2), layout="constrained")
    names = ["Sequential JS", "Web Workers", "Transferable", "ARV"]
    entries = list(result["imports"].values())
    index = range(len(entries))
    colors = ["#4d616f", "#2e6773", "#27836b", "#a44c32"]
    for offset, field, label in [(-0.18, "p95Ms", "p95"), (0.18, "p99Ms", "p99")]:
        axes[0].bar(
            [i + offset for i in index],
            [row[field] for row in entries],
            width=0.34,
            color=colors,
            alpha=0.55 if offset < 0 else 1,
            label=label,
        )
    axes[0].set(
        title="Import to first rendered frame",
        ylabel="Latency (ms)",
        xticks=list(index),
        xticklabels=names,
    )
    axes[0].legend(
        handles=[
            Patch(facecolor="#999", label="p95"),
            Patch(facecolor="#444", label="p99"),
        ],
        loc="upper left",
        ncols=2,
        frameon=False,
    )
    axes[0].set_ylim(0, max(row["p99Ms"] for row in entries) * 1.17)
    axes[1].bar(
        index,
        [row["observedPrivatePeakMiB"] for row in entries],
        color=colors,
        width=0.62,
    )
    axes[1].set(
        title="Highest observed Chrome private commit",
        ylabel="MiB",
        xticks=list(index),
        xticklabels=names,
    )
    for chart in axes:
        chart.grid(axis="y", alpha=0.2)
        chart.set_axisbelow(True)
        chart.tick_params(axis="x", labelsize=8)
    figure.suptitle("Voxkera H01 · Copper Relay asset import", weight="bold")
    figure.savefig(destination, dpi=170)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--plot", type=Path)
    args = parser.parse_args()
    result = summarize(args.folder)
    print(json.dumps(result, indent=2))
    if args.plot:
        plot(result, args.plot)


if __name__ == "__main__":
    main()
