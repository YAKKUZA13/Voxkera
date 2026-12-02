"""Plot measured build, update, query batch and single-query p95 at the largest size."""
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt


def main():
    directory = Path(__file__).parent / "results"
    summary = json.loads((directory / "summary.json").read_text(encoding="utf-8"))
    size = max(row["size"] for row in summary["conditions"])
    conditions = {(row["mode"], row["layout"]): row for row in summary["conditions"] if row["size"] == size}
    modes = [
        ("sequential", "Sequential", "#5477a7"),
        ("worker-shards", "Worker shards", "#dd8e37"),
        ("arv-shared", "ARV shared", "#48916c"),
    ]
    layouts = ["uniform", "clusters", "hotspot"]
    phases = [
        ("Build", lambda row: row["build"]["e2eMs"]["median"]),
        ("Moving updates", lambda row: row["update"]["e2eMs"]["median"]),
        ("Query batch after updates", lambda row: row["queryAfter"]["e2eMs"]["median"]),
        ("One query after updates (p95)", lambda row: row["single"]["p95Ms"]),
    ]
    fig, axes = plt.subplots(2, 2, figsize=(10, 7), layout="constrained")
    width = 0.23
    for axis, (title, metric) in zip(axes.flat, phases, strict=True):
        for index, (mode, label, color) in enumerate(modes):
            axis.bar(
                [i + (index - 1) * width for i in range(len(layouts))],
                [metric(conditions[mode, layout]) for layout in layouts],
                width, label=label, color=color,
            )
        axis.set(title=title, ylabel="End-to-end time (ms)",
                 xticks=range(len(layouts)), xticklabels=[s.title() for s in layouts])
        axis.grid(axis="y", alpha=0.25)
        axis.set_axisbelow(True)
    handles, labels = axes[0, 0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="outside lower center", ncols=3)
    fig.suptitle(f"H12 spatial index • {size:,} items, seven browser trials per condition")
    fig.savefig(directory / "spatial-index.png", dpi=160)


if __name__ == "__main__":
    main()
