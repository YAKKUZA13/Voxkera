import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
import math
import re
from pathlib import Path
from statistics import mean, median

MODES = ("main", "worker", "arv", "webgpu")
LABELS = {"main": "Main thread", "worker": "Web Workers", "arv": "ARV threads", "webgpu": "WebGPU"}
COLORS = {"main": "#b45309", "worker": "#2563eb", "arv": "#087f5b", "webgpu": "#8b5cf6"}
HASH_MAX = 2 ** 32 - 1


def describe(values):
    if not values:
        return None
    data = sorted(values)

    def percentile(p):
        return data[math.ceil(p * len(data)) - 1]

    return {"n": len(data), "p50": median(data), "p95": percentile(.95), "p99": percentile(.99), "max": data[-1]}


def validate_trial(row, config, duration, reference):
    assert all(row[field] == value for field, value in config.items())
    planned = duration * row["hz"] // 1000
    assert row["planned"] == planned
    idle = row["mode"] == "idle"
    frames, ticks, inputs = (row[key] for key in ("frames", "ticks", "inputs"))
    assert bool(ticks) != idle and len(frames) > 10
    assert set(row["supported"]) == {"longtask", "event"}
    assert len(inputs) == len(row["dispatches"]) > 0
    assert (row["workers"] >= 2) == (row["mode"] in ("worker", "arv"))
    if not idle:
        gates = row["ready"]["gate"]
        assert row["ready"]["rejectsTorn"] and [gate["version"] for gate in gates] == [5, 6, 9, 17]
        for index, gate in enumerate(gates):
            assert gate["iterations"] == (31 if index == 1 else row["iterations"])
            if reference is not None:
                key = f'{gate["iterations"]}/{gate["version"]}'
                assert reference[key] == (gate["hashes"], gate["cells"])
        if row["mode"] == "webgpu":
            assert row["ready"]["gpu"] and "isFallbackAdapter" in row["ready"]["gpu"]
    versions = {0: -math.inf}
    last = 0
    previous_done = 0
    for version, began, done, left, right in ticks:
        assert last < version <= planned and 0 <= previous_done <= began <= done
        assert began < duration and all(0 <= value <= HASH_MAX for value in (left, right))
        if reference is not None:
            assert reference[f'{row["iterations"]}/{version}'][0] == [left, right]
        versions[version] = done
        last, previous_done = version, done
    previous_stamp = -1
    previous_version = 0
    for stamp, draw, version in frames:
        assert previous_stamp < stamp <= duration and stamp >= 0
        assert previous_version <= version and versions[version] <= draw
        previous_stamp, previous_version = stamp, version
    for (timestamp, began, draw), (offset, sent) in zip(inputs, row["dispatches"], strict=True):
        assert 0 < offset < duration and abs(timestamp - sent) < 3 and timestamp <= began + 2 <= draw + 2
    for elapsed, length in row["longTasks"]:
        assert elapsed < duration and elapsed + length > 0 and length >= 50
    assert row["cpu"]["windowMs"] >= duration
    assert all(1000 <= row["elapsedMs"] <= duration for row in row["gpuSamples"])
    assert all(sample["totalInstances"] > 0 for sample in row["gpuSamples"])


def validate(raw, env, manifest_bytes, partial):
    assert hashlib.sha256(manifest_bytes).hexdigest() == env["buildSha256"]
    records = [json.loads(line) for line in raw.splitlines() if line]
    assert all(row["phase"] in ("trial", "audit") for row in records)
    audit = records[-1] if records and records[-1]["phase"] == "audit" else None
    assert partial or audit
    data = records[:-1] if audit else records
    expected = [(rep + 1, position, config) for rep, block in enumerate(env["order"])
                for position, config in enumerate(block)]
    assert len(data) <= len(expected)
    if audit:
        assert audit["trials"] == len(data) == len(expected)
    reference = {key: (hashes, cells) for key, hashes, cells in audit["reference"]} if audit else None
    if audit:
        assert len(reference) == len(audit["reference"])
    for row, (rep, position, config) in zip(data, expected):
        assert row["phase"] == "trial" and (row["repetition"], row["position"]) == (rep, position)
        validate_trial(row, config, env["durationMs"], reference)
    return data, audit, reference


def observations(row, refresh, duration):
    window = row["cpu"]["windowMs"]
    previous = {proc["id"]: proc["cpuTime"] for proc in row["cpu"]["before"]}
    cpu_ms = sum(max(0, proc["cpuTime"] - previous.get(proc["id"], 0)) * 1000 for proc in row["cpu"]["after"])
    gaps = [b[0] - a[0] for a, b in zip(row["frames"], row["frames"][1:])]
    missed = sum(max(0, math.floor(gap / refresh + .5) - 1) for gap in gaps)
    gpu = [sum(max(0, engine[2]) for engine in sample["engines"]) for sample in row["gpuSamples"]]
    gpu_by_sample = []
    for sample in row["gpuSamples"]:
        totals = Counter()
        for _, name, value in sample["engines"]:
            totals[name] += max(0, value)
        gpu_by_sample.append(totals)
    events = defaultdict(float)
    for interaction, _, _, _, event_duration in row["eventTiming"]:
        events[interaction] = max(events[interaction], event_duration)
    published = sum(done <= duration for _, _, done, _, _ in row["ticks"])
    viewed = {version for _, _, version in row["frames"] if version > 0}
    period = 1000 / row["hz"] if row["hz"] else 0
    return {
        "gaps": gaps, "missed": missed, "inputDelay": [max(0, start - t) for t, start, _ in row["inputs"]],
        "inputDraw": [max(0, draw - t) for t, _, draw in row["inputs"]],
        "long": [length for _, length in row["longTasks"]],
        "eventTiming": list(events.values()), "published": published,
        "late": len(row["ticks"]) - published, "planned": row["planned"], "viewed": len(viewed),
        "snapshotMs": [done - began for _, began, done, _, _ in row["ticks"]],
        "snapshotAgeMs": [draw - (version - 0.5) * period for _, draw, version in row["frames"] if version],
        "cpuCoreEquivalent": cpu_ms / window, "gpu": gpu, "gpuBySample": gpu_by_sample,
        "workers": row["workers"],
    }


def aggregate(rows, duration):
    def series(field):
        return [value for row in rows for value in row[field]]

    gaps = series("gaps")
    lost = sum(row["missed"] for row in rows)
    planned = sum(row["planned"] for row in rows)
    published = sum(row["published"] for row in rows)
    late = sum(row["late"] for row in rows)
    long = series("long")
    gpu = series("gpu")
    engines = series("gpuBySample")
    engine_names = sorted({name for sample in engines for name in sample})
    return {
        "trials": len(rows),
        "frameIntervalMs": describe(gaps), "missedFrameBudget": lost,
        "missedFramePercent": 100 * lost / (len(gaps) + lost),
        "inputDelayMs": describe(series("inputDelay")), "inputToDrawMs": describe(series("inputDraw")),
        "eventTimingReportedMs": describe(series("eventTiming")),
        "longTasks": len(long), "longTaskDurationMs": describe(long),
        "planned": planned, "published": published, "late": late, "coalesced": planned - published - late,
        "snapshotHz": published / (len(rows) * duration / 1000),
        "visibleSnapshots": sum(row["viewed"] for row in rows),
        "snapshotLatencyMs": describe(series("snapshotMs")), "renderedSnapshotAgeMs": describe(series("snapshotAgeMs")),
        "cpuCoreEquivalentMean": mean(row["cpuCoreEquivalent"] for row in rows),
        "gpuEnginePercentMean": mean(gpu) if gpu else None, "gpuSamples": len(gpu),
        "gpuSampledTrials": sum(bool(row["gpu"]) for row in rows),
        "gpuEnginePercentByTypeMean": {name: mean(sample[name] for sample in engines) for name in engine_names},
        "workerCount": sorted({row["workers"] for row in rows}),
    }


def summarize(trials, env, audit, reference):
    render_baselines = {}
    for trial in trials:
        if trial["mode"] == "idle":
            frames = trial["frames"]
            render_baselines[trial["repetition"]] = median(b[0] - a[0] for a, b in zip(frames, frames[1:]))
    if audit:
        assert len(render_baselines) == env["repeats"]
    nominal = median(render_baselines.values()) if render_baselines else 1000 / 60
    buckets = defaultdict(list)
    individual = []
    for trial in trials:
        refresh = render_baselines.get(trial["repetition"], nominal)
        metrics = observations(trial, refresh, env["durationMs"])
        key = (trial["tier"], trial["hz"], trial["mode"])
        buckets[key].append(metrics)
        individual.append({"mode": trial["mode"], "tier": trial["tier"], "hz": trial["hz"],
                           "repetition": trial["repetition"], **aggregate([metrics], env["durationMs"])})
    conditions = {f"{tier}/{hz}/{mode}": aggregate(items, env["durationMs"]) for (tier, hz, mode), items in sorted(buckets.items())}
    return {
        "audit": {"complete": audit is not None, "trials": len(trials), "referenceSnapshots": len(reference or {}),
                  "verifiedPublications": sum(len(trial["ticks"]) for trial in trials) if audit else None,
                  "gpuSamplerErrors": audit["gpuErrors"] if audit else [],
                  "gpuSampledTrials": sum(bool(trial["gpuSamples"]) for trial in trials)},
        "idleMedianFrameMsByRepetition": render_baselines, "conditions": conditions, "trials": individual,
    }


def plot(summary, env, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    values = summary["conditions"]
    rates = env["hzValues"]

    def curves(ax, tier, key, percentile=None):
        for mode in MODES:
            data = [values.get(f"{tier}/{rate}/{mode}") for rate in rates]
            if not any(data):
                continue
            points = [row.get(key) if row else None for row in data]
            if percentile:
                points = [row.get(percentile) if row else None for row in points]
            ax.plot(rates, points, color=COLORS[mode], marker="o", markersize=4, linewidth=1.6, label=LABELS[mode])
        ax.set_xticks(rates)
        ax.set_xlabel("Target simulation rate, Hz")
        ax.grid(axis="y", alpha=.22)

    idle = values.get("idle/0/idle", {})
    fig, axes = plt.subplots(2, 2, figsize=(11, 7.5), sharey="row", layout="constrained")
    for col, tier in enumerate(("light", "heavy")):
        for index, (key, title) in enumerate((
            ("frameIntervalMs", "rAF frame interval p95"),
            ("inputToDrawMs", "Input to next draw p95"),
        )):
            ax = axes[index, col]
            curves(ax, tier, key, "p95")
            if idle:
                ax.axhline(idle[key]["p95"], color="#64748b", linestyle="--", linewidth=1.1, label="Idle")
            ax.set(title=f"{tier.capitalize()} · {title}", ylabel="ms")
    axes[0, 0].legend(fontsize=8, loc="best")
    fig.suptitle("H09 · Interactive response with a fixed scene")
    fig.savefig(output / "responsiveness.png", dpi=160)
    plt.close(fig)

    fig, axes = plt.subplots(2, 2, figsize=(11, 7.5), layout="constrained")
    for col, tier in enumerate(("light", "heavy")):
        ax = axes[0, col]
        curves(ax, tier, "snapshotHz")
        ax.plot(rates, rates, color="#64748b", linestyle="--", linewidth=1, label="Target")
        ax.set(title=f"{tier.capitalize()} · Snapshots published in window", ylabel="Hz")
    axes[0, 0].legend(fontsize=8, loc="best")
    curves(axes[1, 0], "heavy", "cpuCoreEquivalentMean")
    axes[1, 0].set(title="Heavy · Browser CPU usage", ylabel="Logical CPU equivalents")
    curves(axes[1, 1], "heavy", "gpuEnginePercentMean")
    axes[1, 1].set(title="Heavy · Browser GPU usage", ylabel="Summed engine %")
    fig.suptitle("H09 · Delivered updates and browser resource usage")
    fig.savefig(output / "workload.png", dpi=160)
    plt.close(fig)


def load_run(source, partial):
    env_bytes = (source / "environment.json").read_bytes()
    build_bytes = (source / "build.json").read_bytes()
    path = source / "trials.ndjson"
    raw = path.read_bytes() if path.exists() else gzip.decompress((source / "trials.ndjson.gz").read_bytes())
    if partial and not raw.endswith(b"\n"):
        raw = raw[:raw.rfind(b"\n") + 1] if b"\n" in raw else b""
    env = json.loads(env_bytes)
    trials, audit, reference = validate(raw, env, build_bytes, partial)
    return env, env_bytes, build_bytes, raw, trials, audit, reference


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--extra", type=Path, action="append", default=[], help="include independent repetitions with the same configuration")
    parser.add_argument("--partial", action="store_true")
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    if args.partial and args.extra:
        parser.error("--extra requires complete runs")
    env, env_bytes, build_bytes, raw, trials, audit, reference = load_run(args.source, args.partial)
    combined = dict(env)
    run_ids = {env["startedAt"]}
    sources = [{"startedAt": env["startedAt"], "repeats": env["repeats"], "rawSha256": hashlib.sha256(raw).hexdigest()}]
    gpu_errors = [audit["gpuError"]] if audit and audit["gpuError"] else []
    for path in args.extra:
        extra_env, _, _, extra_raw, extra_trials, extra_audit, extra_reference = load_run(path, False)
        assert extra_env["startedAt"] not in run_ids, f"{path}: run already included"
        run_ids.add(extra_env["startedAt"])
        sources.append({"startedAt": extra_env["startedAt"], "repeats": extra_env["repeats"],
                        "rawSha256": hashlib.sha256(extra_raw).hexdigest()})
        for field in ("buildSha256", "sourceSha256", "browser", "cpu", "durationMs", "viewport", "hzValues", "modes"):
            assert extra_env[field] == env[field], f"{path}: different {field}"
        assert extra_env["setup"]["tiers"] == env["setup"]["tiers"]
        trials.extend({**trial, "repetition": trial["repetition"] + combined["repeats"]} for trial in extra_trials)
        combined["repeats"] += extra_env["repeats"]
        for key, value in extra_reference.items():
            assert key not in reference or reference[key] == value
            reference[key] = value
        if extra_audit["gpuError"]:
            gpu_errors.append(extra_audit["gpuError"])
    error_codes = []
    for error in gpu_errors:
        match = re.search(r"FullyQualifiedErrorId\s*:\s*([^\r\n]+)", error)
        error_codes.append(match[1].strip() if match else error.strip())
    result = summarize(trials, combined, {"gpuErrors": error_codes} if audit else None, reference)
    result["sources"] = sources
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(raw, mtime=0))
    (args.output / "summary.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    if args.plot:
        plot(result, env, args.output)
    print(json.dumps(result["audit"], indent=2))


if __name__ == "__main__":
    main()
