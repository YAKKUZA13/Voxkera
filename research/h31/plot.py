from __future__ import annotations

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

from matplotlib import pyplot as plt

MIB = 1024**2
VARIANTS = (
    ("actual", "Current pipeline"),
    ("count-only", "Count only"),
    ("byte-aware", "Byte-aware"),
    ("multi-resource", "Multi-resource"),
)
SCENARIOS = (
    ("mixed", "1× mixed"),
    ("burst-2x", "2×"),
    ("burst-5x", "5×"),
    ("burst-10x", "10×"),
    ("slow-consumer", "Slow consumer"),
)


def read(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def bars(primary: Path, peak: plt.Axes, completion: plt.Axes) -> None:
    outcomes = read(primary / "summary.json")["outcomes"]
    indexed = {(row["scenario"], row["variant"]): row for group in outcomes for row in group}
    for index, (variant, label) in enumerate(VARIANTS):
        shift = (index - 1.5) * 0.19
        positions = [pos + shift for pos in range(len(SCENARIOS))]
        rows = [indexed[(case, variant)] for case, _ in SCENARIOS]
        bytes_by_case = [
            next(axis["p50"] for axis in row["axis"] if axis["key"] == "accountedBytes")
            / MIB
            for row in rows
        ]
        comparison = [100 * row["completed"]["p50"] for row in rows]
        peak.bar(positions, bytes_by_case, width=0.18, label=label)
        completion.bar(positions, comparison, width=0.18)
    for axis in (peak, completion):
        axis.set_xticks(range(len(SCENARIOS)), [label for _, label in SCENARIOS])
        axis.grid(axis="y", alpha=0.25)
        axis.set_axisbelow(True)
    peak.set_ylabel("Sampled peak logical bytes (MiB)")
    completion.set_ylabel("Required requests published (%)")
    completion.set_ylim(0, 105)
    peak.legend(ncols=2, loc="upper left")


def endurance_lines(endurance: Path, axis: plt.Axes) -> None:
    for variant, label in VARIANTS:
        file = endurance / f"{variant}-endurance.json"
        if not file.exists():
            continue
        data = read(file)
        if data["outcome"] != "completed":
            raise ValueError(f"Incomplete endurance run: {variant}")
        active = [sample for sample in data["samples"] if not sample.get("afterForcedGC")]
        x = [sample["elapsedMs"] / 60_000 for sample in active]
        y = [sample["heap"]["usedSize"] / MIB for sample in active]
        (line,) = axis.plot(x, y, marker=".", label=label)
        post = data["samples"][-1]
        axis.scatter(
            post["elapsedMs"] / 60_000,
            post["heap"]["usedSize"] / MIB,
            facecolors="none",
            edgecolors=line.get_color(),
        )
    axis.set_xlabel("Elapsed minutes")
    axis.set_ylabel("JS heap (MiB)")
    axis.set_title("Wall time at unequal cycle counts, hollow marker after forced GC")
    axis.legend()
    axis.grid(alpha=0.25)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("primary", type=Path)
    parser.add_argument("endurance", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    figure, (peak, completion, memory) = plt.subplots(
        3, 1, figsize=(9.6, 8), layout="constrained"
    )
    figure.suptitle("H31 — Runtime admission and overload recovery", fontsize=15)
    bars(args.primary, peak, completion)
    endurance_lines(args.endurance, memory)
    figure.savefig(args.output, dpi=160)


if __name__ == "__main__":
    main()

