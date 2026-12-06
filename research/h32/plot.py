import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import ScalarFormatter


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--results", type=Path, default=Path("research/h32/results"))
    args = parser.parse_args()
    summary = json.loads((args.results / "summary.json").read_text(encoding="utf-8"))
    fig, axes = plt.subplots(1, 3, figsize=(13.6, 4.5), sharey=True)
    colors = {
        "unit-ts": "#486dd0",
        "greedy-ts": "#4c5868",
        "greedy-wasm-scalar": "#9f733b",
        "gpu-resident": "#087b6f",
        "gpu-readback-expanded": "#b95163",
    }
    labels = {
        "unit-ts": "TS unit",
        "greedy-ts": "TS greedy",
        "greedy-wasm-scalar": "Wasm scalar greedy",
        "gpu-resident": "GPU resident",
        "gpu-readback-expanded": "GPU readback + CPU emit",
    }
    for axis, side in zip(axes, (16, 32, 64)):
        scenarios = {
            int(row["id"].split("-")[-1]): row
            for row in summary["scenarios"]
            if row["id"].startswith(f"mixed-{side}-")
            and row["id"].split("-")[-1].isdigit()
        }
        batches = sorted(scenarios)
        for variant, color in colors.items():
            samples = [
                (batch, scenarios[batch]["variants"][variant]["stages"]["completionMs"]["p50"])
                for batch in batches
                if variant in scenarios[batch]["variants"]
                and scenarios[batch]["variants"][variant]["stages"]["completionMs"]["p50"] is not None
            ]
            if samples:
                x, y = zip(*samples)
                axis.plot(x, y, marker="o", label=labels[variant], color=color, linewidth=1.8)
        axis.set(xscale="log", yscale="log", title=f"Mixed {side}³", xlabel="Chunks in batch")
        axis.set_xticks(batches)
        axis.xaxis.set_major_formatter(ScalarFormatter())
        axis.grid(axis="y", alpha=0.25)
        axis.spines[["right", "top"]].set_visible(False)
    axes[0].set_ylabel("Full draw completion p50 (ms)")
    handles, legend = axes[1].get_legend_handles_labels()
    fig.legend(handles, legend, loc="lower center", ncol=5, frameon=False)
    fig.subplots_adjust(left=0.07, bottom=0.22, top=0.88, wspace=0.16)
    fig.savefig(args.results / "completion.png", dpi=170)


if __name__ == "__main__":
    main()
