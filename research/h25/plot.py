"""Plot matched visibility measurements and command overhead from H25 reports."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt


STYLES = {
    "cpu": ("#215382", "o"),
    "readback": ("#b04b34", "s"),
    "resident": ("#16805d", "D"),
}


def payload(results):
    groups = {}
    for filename in results:
        report = json.loads(filename.read_text(encoding="utf-8"))
        if report["campaign"] != "main":
            raise ValueError(f"expected a main summary: {filename}")
        for group in report["scenarios"]:
            if group["id"] in groups:
                raise ValueError(f"duplicate result: {group['id']}")
            groups[group["id"]] = group
    return groups


def median(row, field):
    return (row.get(field) or {}).get("p50")


def lines(axis, groups, x_attr, y_key, x_label, y_label):
    for variant, (color, marker) in STYLES.items():
        points = []
        for group in groups:
            row = next((entry for entry in group["variants"] if entry["variant"] == variant), None)
            med = median(row, y_key) if row else None
            if med is not None:
                points.append((x_attr(group), med))
        if points:
            x, y = zip(*points, strict=True)
            axis.plot(x, y, color=color, marker=marker, label=variant, linewidth=1.6)
    axis.set_xlabel(x_label)
    axis.set_ylabel(y_label)
    axis.grid(alpha=0.25)


def performance(groups, target):
    scale = [groups[key] for key in ["uniform-1k", "uniform-10k", "uniform-50k", "uniform-100k"]]
    fraction = [groups[key] for key in ["visible-05-10k", "uniform-10k", "visible-50-10k", "visible-95-10k"]]
    diversity = [groups[key] for key in ["uniform-10k", "groups-40-10k", "groups-400-10k"]]
    fig, grid = plt.subplots(2, 2, figsize=(10, 7.3))
    lines(grid[0, 0], scale, lambda row: row["count"], "activeCpuP50Ms",
          "Objects", "CPU work (median block, ms)")
    lines(grid[0, 1], scale, lambda row: row["count"], "submittedFrameP95Ms",
          "Objects", "Submit interval p95 (median block, ms)")
    for axis in grid[0]:
        axis.set_xscale("log")
    lines(grid[1, 0], fraction, lambda row: row["realized"]["fraction"]["p50"] * 100,
          "activeCpuP50Ms", "Realized sphere visibility (%)", "CPU work (median block, ms)")
    lines(grid[1, 1], diversity, lambda row: row["geometryCount"] * row["materialCount"], "renderEncodeP50Ms",
          "Draw groups", "Encode time (median block, ms)")
    grid[1, 1].set_xscale("log")
    handles, labels = grid[0, 0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="lower center", ncol=3, frameon=False)
    fig.suptitle("H25 matched WebGPU controls")
    fig.tight_layout(rect=(0, 0.045, 1, 0.96))
    fig.savefig(target, dpi=145)
    plt.close(fig)


def commands(audit, target):
    rows = []
    for case in audit["cases"]:
        if case["id"] not in {"uniform-10k", "groups-40-10k", "groups-400-10k", "groups-400-sparse-10k"}:
            continue
        resident = next(control for control in case["controls"] if control["variant"] == "resident")
        issued = resident["samples"][0]["issuedCommands"]
        counts = sorted(sample["nonzeroArgs"] for sample in resident["samples"])
        rows.append((case["id"], issued, counts[(len(counts) - 1) // 2]))
    fig, axis = plt.subplots(figsize=(8, 3.5))
    y = list(range(len(rows)))
    axis.barh([value - 0.17 for value in y], [issued for _, issued, _ in rows], height=0.3,
              color="#215382", label="Issued indirect commands")
    axis.barh([value + 0.17 for value in y], [live for _, _, live in rows], height=0.3,
              color="#16805d", label="Nonzero args, median audit frame")
    axis.set_yticks(y, [name for name, _, _ in rows])
    axis.set_xlabel("Draw commands")
    axis.grid(axis="x", alpha=0.25)
    axis.legend(loc="lower right", frameon=False)
    fig.tight_layout()
    fig.savefig(target, dpi=145)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("summaries", type=Path, nargs="+")
    parser.add_argument("--audit", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    performance(payload(args.summaries), args.out / "matched-controls.png")
    commands(json.loads(args.audit.read_text(encoding="utf-8")), args.out / "indirect-commands.png")


if __name__ == "__main__":
    main()
