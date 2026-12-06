"""Render paired H24 edit speed and GL traffic from the archived summary."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("summary", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    summary = json.loads(args.summary.read_text(encoding="utf-8"))
    data = {row["scenario"]: row["variants"] for row in summary["scenarios"]}
    candidates = ("full", "brick", "mask", "hybrid")
    densities = (1, 10, 25, 50)
    fig, grid = plt.subplots(2, 2, layout="constrained", figsize=(10, 6.7))
    for row, pattern in enumerate(("clustered", "random")):
        for name in candidates:
            speed = []
            upload = []
            for density in densities:
                effects = data[f"mixed-{density}-{pattern}"][name]["vsChunk"]
                speed.append(effects["readyMs"]["ratio"]["p50"])
                upload.append(effects["glUploadBytes"]["percentChange"]["p50"])
            grid[row, 0].plot(densities, speed, marker="o", label=name)
            grid[row, 1].plot(densities, upload, marker="o", label=name)
        grid[row, 0].axhline(1.0, color="0.5", linestyle="--")
        grid[row, 0].axhline(1.25, color="0.5", linestyle=":")
        grid[row, 1].axhline(0, color="0.5", linestyle="--")
        grid[row, 1].axhline(-30, color="0.5", linestyle=":")
        grid[row, 0].set_ylabel(f"{pattern.title()}\nEdit-to-ready p95 ratio")
        grid[row, 1].set_ylabel("Median upload change (%)")
        for axis in grid[row]:
            axis.set_xticks(densities, labels=[f"{density}%" for density in densities])
            axis.set_xlabel("Changed fraction of a 32³ chunk")
            axis.grid(alpha=0.25)
    grid[0, 0].legend(loc="best")
    fig.suptitle("H24 mixed terrain — paired against dirty chunk\nExploratory tails, 7 blocks")
    fig.savefig(args.output, dpi=180, metadata={"Title": "H24 mixed terrain"})
    plt.close(fig)


if __name__ == "__main__":
    main()
