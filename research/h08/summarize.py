import argparse
from collections import Counter
import gzip
import json
from pathlib import Path
from statistics import median


STRESS = [
    ("C01", None, "Atomic counter"),
    ("C02", None, "SharedMap histories"),
    ("C03", 0, "Channel · rendezvous"),
    ("C03", 1, "Channel · capacity 1"),
    ("C03", 4, "Channel · capacity 4"),
]
LIFECYCLE = [
    ("C04", "Channel close"),
    ("C05", "Nested scopes"),
    ("C06", "Lock inversion"),
    ("C07", "Pool stop and restart"),
    ("C08", "Reference lifetime"),
    ("C09", "Cyclic references"),
    ("C10", "Heap exhaustion"),
    ("C11", "Native cancellation"),
    ("C12", "Compiler differential"),
]
STATUS = {
    "pass": ("Pass", "#047857"),
    "expected_timeout": ("Watchdog fired", "#aa5608"),
    "covered_in_h07": ("H07", "#516175"),
    "unsupported": ("Unsupported", "#516175"),
    "fail": ("Fail", "#b91c1c"),
    "timeout": ("Unexpected timeout", "#b91c1c"),
}
BLUE = "#2563eb"
GREEN = "#047857"
ORANGE = "#b45309"
MIB = 2 ** 20


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def related(trials, case, capacity=None):
    return [
        row for row in trials
        if row["id"] == case and (capacity is None or row["input"]["capacity"] == capacity)
    ]


def summarize(trials, environment, source_summary):
    statuses = dict(Counter(row["status"] for row in trials))
    expected = source_summary.get("statusCounts", {
        status: source_summary[status] for status in STATUS if status in source_summary
    })
    if statuses != expected:
        raise ValueError(f"Trial statuses {statuses} disagree with recorded summary {expected}")

    lanes = sorted(set(environment["lanes"]))
    scenarios = sorted({row["id"] for row in trials})
    stress = []
    for case, capacity, label in STRESS:
        series = related(trials, case, capacity)
        coverage = {}
        for count in lanes:
            cell = [row for row in series if row["input"]["count"] == count]
            coverage[str(count)] = {"pass": sum(row["status"] == "pass" for row in cell), "total": len(cell)}
        stress.append({"id": case, "capacity": capacity, "label": label, "coverage": coverage})

    counter = []
    for count in lanes:
        samples = []
        for row in related(trials, "C01"):
            if row["input"]["count"] != count or "observed" not in row:
                continue
            expected_total = count * row["input"]["steps"]
            samples.append({
                "seed": row["input"]["seed"],
                "expected": expected_total,
                "atomicLost": expected_total - row["observed"]["actual"],
                "controlLost": expected_total - row["observed"]["control"],
            })
        losses = [100 * sample["controlLost"] / sample["expected"] for sample in samples]
        counter.append({"workers": count, "samples": samples, "controlLostPctMedian": median(losses) if losses else None})

    differential = []
    for row in related(trials, "C12"):
        observed = row.get("observed", {})
        compiled, erased = observed.get("compiled", []), observed.get("erased", [])
        differential.append({
            "inputs": len(row["input"]["cases"]),
            "matched": sum(a == b for a, b in zip(compiled, erased)),
            "passedReference": row["status"] == "pass",
        })

    return {
        "startedAt": source_summary["startedAt"],
        "finishedAt": source_summary["finishedAt"],
        "workers": lanes,
        "seeds": environment["seeds"],
        "statusCounts": statuses,
        "scenarioCounts": {case: dict(Counter(row["status"] for row in related(trials, case))) for case in scenarios},
        "stressCoverage": stress,
        "counter": counter,
        "mapOperations": sum(len(row.get("observed", {}).get("history", [])) for row in related(trials, "C02")),
        "channelMessages": {
            str(capacity): sum(len(row.get("observed", [])) for row in related(trials, "C03", capacity))
            for capacity in (0, 1, 4)
        },
        "differential": differential,
    }


def plot_correctness(plt, summary, destination):
    figure, (matrix, lifecycle) = plt.subplots(1, 2, figsize=(12, 4.8), layout="constrained",
                                               gridspec_kw={"width_ratios": [1.12, 1]})
    figure.suptitle("H08 · Concurrent operations and task lifecycle", fontsize=16)
    counts = summary["workers"]
    stress = summary["stressCoverage"]
    coverage = [[row["coverage"][str(count)] for count in counts] for row in stress]
    matrix.imshow(
        [[cell["pass"] / cell["total"] if cell["total"] else float("nan") for cell in row] for row in coverage],
        cmap="RdYlGn", vmin=0, vmax=1, aspect="auto",
    )
    matrix.set(title="Stress cases passed / recorded", xlabel="Workers",
               xticks=range(len(counts)), xticklabels=counts,
               yticks=range(len(stress)), yticklabels=[f'{row["id"]}  {row["label"]}' for row in stress])
    matrix.set_xticks([x - 0.5 for x in range(1, len(counts))], minor=True)
    matrix.set_yticks([y - 0.5 for y in range(1, len(stress))], minor=True)
    matrix.grid(which="minor", color="white", alpha=0.35)
    matrix.tick_params(which="minor", bottom=False, left=False)
    for y, row in enumerate(coverage):
        for x, cell in enumerate(row):
            passed, total = cell["pass"], cell["total"]
            matrix.text(x, y, f"{passed}/{total}" if total else "—", ha="center", va="center",
                        color="white" if total and (passed == total or passed == 0) else "#172332")

    lifecycle.set(title="Lifecycle and compiler cases", yticks=range(len(LIFECYCLE)),
                  yticklabels=[f"{case}  {label}" for case, label in LIFECYCLE])
    lifecycle.set_xlim(0, 1)
    lifecycle.set_ylim(len(LIFECYCLE) - 0.5, -0.5)
    lifecycle.set_xticks([])
    lifecycle.tick_params(axis="y", length=0)
    for spine in lifecycle.spines.values():
        spine.set_visible(False)
    cases = summary["scenarioCounts"]
    for y, (case, _) in enumerate(LIFECYCLE):
        outcomes = cases.get(case, {})
        labels = [f"{STATUS[status][0]} ({count})" for status, count in outcomes.items()]
        color = STATUS[next(iter(outcomes))][1] if len(outcomes) == 1 else "#172332"
        lifecycle.axhline(y + 0.5, color="#e2e8f0", linewidth=0.8)
        lifecycle.text(0.02, y, " · ".join(labels) or "—", color=color, va="center", fontsize=10)
    figure.savefig(destination / "correctness.png", dpi=160)
    plt.close(figure)


def plot_counter(plt, summary, destination):
    figure, axis = plt.subplots(figsize=(8, 4.6), layout="constrained")
    figure.suptitle("H08 · C01 concurrent counter", fontsize=16)
    groups = summary["counter"]
    for x, group in enumerate(groups):
        samples = group["samples"]
        shifts = [(index - (len(samples) - 1) / 2) * 0.036 for index in range(len(samples))]
        for name, shift, color, marker, label in [
            ("controlLost", -0.17, ORANGE, "o", "Non-atomic control · each seed"),
            ("atomicLost", 0.17, BLUE, "D", "Atomic · each seed"),
        ]:
            values = [100 * sample[name] / sample["expected"] for sample in samples]
            axis.scatter([x + shift + jitter for jitter in shifts], values, s=28, color=color, marker=marker,
                         alpha=0.8, zorder=3, label=label if x == 0 else None)
            if values:
                axis.hlines(median(values), x + shift - 0.12, x + shift + 0.12, color=color, linewidth=2)
    axis.set(xlabel="Workers", ylabel="Lost increments (% of expected)", ylim=(-4, 100),
             xticks=range(len(groups)), xticklabels=[group["workers"] for group in groups])
    axis.grid(axis="y", alpha=0.25)
    axis.axhline(0, color="#64748b", linewidth=0.8)
    axis.legend(loc="upper left", frameon=False, title="Horizontal line = median")
    figure.savefig(destination / "atomic-counter.png", dpi=160)
    plt.close(figure)


def plot_overlap(plt, overlap, destination):
    phases = ("before", "during", "after")
    profiles = overlap["profiles"]
    figure, grid = plt.subplots(2, 2, figsize=(10, 6.5), layout="constrained")
    figure.suptitle(f'H07 · Before, during and after H08 ({overlap["h08Seconds"]:.1f} s)', fontsize=16)
    metrics = [
        ("Throughput", "Rounds / s", lambda row: row["roundsPerSecond"]),
        ("Round trip p95", "Milliseconds", lambda row: row["roundTripMs"]["p95"]),
        ("Median live shared heap", "MiB", lambda row: row["liveBlockBytesMedian"] / MIB
         if row["liveBlockBytesMedian"] is not None else None),
        ("Median cycle collection pause", "Milliseconds", lambda row: row["sweepMsMedian"]),
    ]
    ticks = [f'{phase.title()}\n{profiles["acyclic"][phase]["sampleCount"]} windows'
             for phase in phases]
    for index, (axis, (title, units, read)) in enumerate(zip(grid.flat, metrics)):
        axis.set_axisbelow(True)
        axis.grid(axis="y", alpha=0.25)
        axis.axvspan(0.68, 1.32, color="#dbeafe", alpha=0.65)
        values = []
        for profile, color, marker, shift in [("acyclic", BLUE, "o", -0.07), ("cycles", GREEN, "D", 0.07)]:
            points = [(x + shift, read(profiles[profile][phase])) for x, phase in enumerate(phases)]
            points = [(x, y) for x, y in points if y is not None]
            if points:
                x, y = zip(*points)
                values.extend(y)
                axis.scatter(x, y, marker=marker, color=color, s=35, label=profile, zorder=3)
                for position, value in points:
                    align, dx = ("right", -5) if shift < 0 else ("left", 5)
                    axis.annotate(f"{value:.3f}" if index != 2 else f"{value:.2f}", (position, value),
                                  xytext=(dx, 4), textcoords="offset points", ha=align, color=color, fontsize=8)
        axis.set(title=title, ylabel=units, xticks=range(len(phases)), xticklabels=ticks, xlim=(-0.52, 2.52))
        if values and index == 0:
            axis.set_ylim(min(values) - 0.075, max(values) + 0.09)
            axis.legend(loc="upper right", frameon=False)
        elif values:
            axis.set_ylim(0, max(values) * 1.22)
    figure.savefig(destination / "h07-overlap.png", dpi=160)
    plt.close(figure)


def main():
    parser = argparse.ArgumentParser(description="Summarize H08 recorded correctness cases")
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    source, destination = args.source, args.destination
    raw = source / "trials.ndjson"
    trials = raw.read_bytes() if raw.is_file() else gzip.decompress((source / "trials.ndjson.gz").read_bytes())
    environment = read_json(source / "environment.json")
    summary = summarize([json.loads(line) for line in trials.splitlines() if line.strip()],
                        environment, read_json(source / "summary.json"))
    overlap_path = source / "h07-overlap.json"
    overlap = read_json(overlap_path) if overlap_path.is_file() else None
    destination.mkdir(parents=True, exist_ok=True)
    (destination / "trials.ndjson.gz").write_bytes(gzip.compress(trials, mtime=0))
    (destination / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    for name in ("environment.json", "build.json", "h07-overlap.json"):
        path = source / name
        if path.is_file() and source.resolve() != destination.resolve():
            (destination / name).write_bytes(path.read_bytes())
    if args.plot:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        plot_correctness(plt, summary, destination)
        plot_counter(plt, summary, destination)
        if overlap:
            plot_overlap(plt, overlap, destination)
    print(summary["statusCounts"])


if __name__ == "__main__":
    main()
