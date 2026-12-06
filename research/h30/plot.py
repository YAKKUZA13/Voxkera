"""Render the H30 readiness and input Pareto views from summary JSON."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D


STYLES = {
    "stock": ("#173f64", "o"),
    "immediate": ("#9f3034", "X"),
    "fixed-16": ("#217553", "s"),
    "time-2": ("#975715", "^"),
    "time-4": ("#6545a1", "D"),
    "priority-4": ("#166c82", "P"),
}


def median(row, field):
    return (row.get(field) or {}).get("p50")


def read_groups(paths):
    groups = {}
    for path in paths:
        report = json.loads(path.read_text(encoding="utf-8"))
        if report["campaign"] != "main":
            raise ValueError(f"expected a main summary: {path}")
        for group in report["scenarios"]:
            if group["id"] in groups:
                raise ValueError(f"duplicate scenario: {group['id']}")
            groups[group["id"]] = group
    return list(groups.values())


def figure(groups, field, ylabel, destination):
    columns = 2
    rows = (len(groups) + columns - 1) // columns
    fig, grid = plt.subplots(rows, columns, figsize=(11, 3.1 * rows), squeeze=False)
    for group, axis in zip(groups, grid.flat, strict=False):
        points = []
        for variant in group["variants"]:
            duration = median(variant, "overallReadyMs")
            response = median(variant, field)
            if variant["completed"] and duration is not None and response is not None:
                points.append((duration, response, variant["variant"]))
        axis.set_title(group["id"])
        axis.set_xlabel("Full completion, median block (ms)")
        axis.set_ylabel(ylabel)
        axis.grid(alpha=0.25)
        if not points:
            axis.text(0.5, 0.5, "No comparable input samples", ha="center", transform=axis.transAxes)
            axis.set_xticks([])
            axis.set_yticks([])
            continue
        efficient = []
        for x, y, name in sorted(points):
            color, marker = STYLES[name]
            axis.scatter(x, y, color=color, marker=marker, s=28, zorder=3)
            if not efficient or y < efficient[-1][1]:
                efficient.append((x, y))
        if len(efficient) >= 2:
            axis.plot(*(list(column) for column in zip(*efficient, strict=True)), color="#8c979d", linewidth=1)
    for axis in list(grid.flat)[len(groups) :]:
        axis.set_axis_off()
    handles = [
        Line2D([], [], color=color, marker=marker, linestyle="none", label=name)
        for name, (color, marker) in STYLES.items()
    ]
    handles.append(Line2D([], [], color="#8c979d", linewidth=1, label="Pareto frontier"))
    fig.legend(handles=handles, loc="lower center", ncol=7, frameon=False, fontsize=9)
    fig.tight_layout(rect=(0, 0.025, 1, 1))
    fig.savefig(destination, dpi=145)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("summaries", type=Path, nargs="+")
    parser.add_argument("--out", type=Path, required=True)
    arguments = parser.parse_args()
    groups = read_groups(arguments.summaries)
    arguments.out.mkdir(parents=True, exist_ok=True)
    figure(groups, "p95ActiveInputMs", "Input p95, median block (ms)", arguments.out / "pareto-input.png")
    figure(groups, "firstVisibleMs", "First expected actor drawn (ms)", arguments.out / "pareto-visible.png")


if __name__ == "__main__":
    main()
