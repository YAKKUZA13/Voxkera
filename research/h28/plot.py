"""Plot measured reuse amortization and browser-ready effects."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))["scopes"]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cpu", type=Path)
    parser.add_argument("browser", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    cpu, browser = load(args.cpu), load(args.browser)
    sizes = (1, 16, 64, 256)
    variants = ("plain", "combined", "offline", "cache-exact", "cache-topology")
    fig, axes = plt.subplots(1, 2, layout="constrained", figsize=(12, 4.7))
    for variant in variants:
        ratios = [cpu[f"palette-topology-{count}/steady"][variant]["pairedSpeedup"] for count in sizes]
        axes[0].plot(sizes, ratios, marker="o", label=variant)
    axes[0].set_xscale("log", base=2)
    axes[0].set_xticks(sizes, labels=[str(count) for count in sizes])
    axes[0].set_xlabel("Palette variants per series")
    axes[0].set_title("CPU compilation")
    scenarios = ("owl-once", "knight-once", "knight-shared-16", "knight-unique-16", "repeat-deep-24")
    for variant in variants:
        ratios = [browser[f"{case}/steady"][variant]["pairedSpeedup"] for case in scenarios]
        axes[1].plot(range(len(scenarios)), ratios, marker="o", label=variant)
    axes[1].set_xticks(range(len(scenarios)), labels=("Owl", "Knight", "Shared 16", "Unique 16", "Deep 24"))
    axes[1].set_title("Browser scene ready, n=14 per condition")
    for axis in axes:
        axis.axhline(1, color="0.5", linestyle="--")
        axis.axhline(1.2, color="0.5", linestyle=":")
        axis.set_ylabel("Paired median speedup vs source compiler")
        axis.grid(alpha=0.25)
    axes[0].legend(loc="best")
    fig.suptitle("H28 compiler and scene readiness")
    fig.savefig(args.output, dpi=180, metadata={"Title": "H28 compiler and scene readiness"})
    plt.close(fig)


if __name__ == "__main__":
    main()
