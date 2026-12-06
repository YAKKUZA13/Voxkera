"""Render H29 paired CPU submission and frame effects from verified analysis JSON."""

import argparse
import json
import math
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("analysis", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    results = json.loads(args.analysis.read_text(encoding="utf-8"))["matrix"]
    cases = list(dict.fromkeys(row["id"] for row in results))
    variants = list(dict.fromkeys(row["variant"] for row in results))
    index = {(entry["id"], entry["variant"]): entry for entry in results}
    cmap = plt.get_cmap("RdBu").with_extremes(bad="#e2e8f0")
    figure, axes = plt.subplots(1, 2, figsize=(18, 11), layout="constrained")
    figure.suptitle("H29 paired layout effects on Edge WebGL2", fontsize=18, fontweight="bold")

    for axis, key, title in zip(axes, ("cpu", "frame"), ("CPU draw-phase p95", "Frame-interval p95")):
        data = [[index[case, variant] for variant in variants] for case in cases]
        ratios = [[entry["effects"][key]["p50"] for entry in row] for row in data]
        image = axis.imshow(
            [[math.log2(ratio) if ratio else math.nan for ratio in row] for row in ratios],
            cmap=cmap,
            vmin=-2,
            vmax=2,
            aspect="auto",
        )
        axis.set_title(title, fontsize=14)
        axis.set_xticks(range(len(variants)), variants, rotation=30, ha="right")
        axis.set_yticks(range(len(cases)), cases)
        for line, row in enumerate(ratios):
            for column, ratio in enumerate(row):
                result = data[line][column]
                if result["variant"] == result["baseline"] and ratio:
                    label = "base"
                elif ratio:
                    label = f"{ratio:.2f}×" + ("*" if result["localGate"] else "")
                else:
                    label = "—" if result["outcome"] == "unsupported" else result["outcome"]
                color = "white" if ratio and abs(math.log2(ratio)) > 1.3 else "#172033"
                axis.text(column, line, label, ha="center", va="center", color=color, fontsize=9)

    legend = figure.colorbar(image, ax=axes, shrink=0.78, ticks=[-2, -1, 0, 1, 2])
    legend.ax.set_yticklabels(["¼×", "½×", "1×", "2×", "≥4×"])
    legend.set_label("Median baseline / candidate")
    figure.supxlabel("* passes the local H29 gates. Base is stock for one geometry and standard instances for derived geometry.")
    figure.savefig(args.output, dpi=150, metadata={"Creator": "Voxkera H29"})


if __name__ == "__main__":
    main()
