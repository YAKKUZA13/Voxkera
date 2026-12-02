import argparse
from collections import Counter
import gzip
import hashlib
from itertools import combinations
import json
from pathlib import Path
from statistics import median, quantiles

MIB = 2 ** 20
ACTIVE = "sample"
MODES = ("stock", "telemetry", "native", "idle", "dispatch-only", "bounded-notes")
LIFECYCLE = ("quiet", "roots-cleared", "pool-stopped", "pool-restarted", "context-closed")
LABELS = {
    "stock": "ARV stock", "telemetry": "ARV telemetry", "native": "Native workers",
    "idle": "Idle pool", "dispatch-only": "Dispatch only", "bounded-notes": "ARV bounded notes",
}
COLORS = {
    "stock": "#9e2870", "telemetry": "#715ba4", "native": "#156681",
    "idle": "#98806b", "dispatch-only": "#386c55", "bounded-notes": "#db780d",
}


def expected_work(env):
    entries = [0]
    payload = [0]
    sizes = 32, 512, 8192
    for round_index in range(1, env["rounds"] + 1):
        count = env["batchSizes"][(round_index - 1) % len(env["batchSizes"])]
        children = sum(index < 2 or index % 16 == 0 for index in range(count))
        words = sum(sizes[(round_index + index) % len(sizes)] for index in range(count)) + 32 * children
        entries.append(entries[-1] + 2 * (count + children))
        payload.append(payload[-1] + 16 * words)
    return entries, payload


def verify(env, build_bytes, raw):
    assert env["buildSha256"] == hashlib.sha256(build_bytes).hexdigest()
    build = json.loads(build_bytes)
    assert len(build["h07Matches"]) == 12 and all(item["equal"] for item in build["h07Matches"].values())
    rows = [json.loads(line) for line in raw.splitlines() if line]
    assert rows[-1]["phase"] == "complete", "Run is incomplete"
    complete = rows[-1]
    profiles = env["modes"]
    assert set(profiles) <= set(MODES) and len(profiles) == len(set(profiles))
    readonly = {mode: [] for mode in profiles}
    process_sets = {}
    duration = env["seconds"] * 1000
    assert duration == env["rounds"] * env["pulseMs"]
    expected_entries, expected_payload = expected_work(env)
    nominal = sorted(set(range(env["sampleMs"], duration + 1, env["sampleMs"])) |
                     {point * 1000 for point in env["checkpoints"]})
    life = next((row for row in rows if row["phase"] == "lifecycles"), None)
    if not env["smoke"] and not env["pilot"]:
        assert life
    expected_phases = ["baseline", *(ACTIVE for _ in nominal), *(LIFECYCLE if life else ())]
    for row in rows[:-1]:
        if not row.get("mode"):
            assert row["phase"] == "lifecycles"
            continue
        readonly[row["mode"]].append(row)
        group = row["phase"], row["nominalMs"]
        process_ids = {proc["pid"] for proc in row["processes"]}
        seen = process_sets.setdefault(group, set())
        assert not seen.intersection(process_ids), "Mixed PIDs across browser profiles"
        seen.update(process_ids)
        if row["phase"] in ("baseline", ACTIVE):
            assert any(proc["type"] == "renderer" for proc in row["processes"])
    for endpoint in complete["profiles"]:
        mode = endpoint["mode"]
        profile = readonly[mode]
        assert [row["phase"] for row in profile] == expected_phases
        actual = [row for row in profile if row["phase"] == ACTIVE]
        assert [row["nominalMs"] for row in actual] == nominal
        assert actual[-1]["elapsedMs"] >= duration - 5, "Nominal time differs from elapsed time"
        all_batches = []
        for row in profile:
            phase = row["phase"]
            rounds = 0 if phase == "baseline" else row["nominalMs"] // env["pulseMs"] if phase == ACTIVE else env["rounds"]
            rounds = 0 if mode == "idle" else rounds
            assert row["round"] == rounds
            no_work = mode in ("dispatch-only", "idle")
            assert row["entries"] == (0 if no_work else expected_entries[rounds])
            assert row["payloadBytes"] == (0 if no_work else expected_payload[rounds])
            all_batches.extend(row["batches"])
            if phase == "context-closed":
                assert row["diagnostics"] is None and row["v8"] is None
            else:
                root_round = 1 if phase == "pool-restarted" else rounds if phase in (ACTIVE, "quiet") and not no_work else 0
                assert row["diagnostics"]["checkedRoots"] == 2 * (min(root_round, 8) + min(root_round, 48))
                assert (row["diagnostics"]["stats"] is None) == (mode == "native")
                stats = row["diagnostics"]["stats"]
                if stats:
                    assert 0 < stats["frontierBytes"] <= stats["reservedBytes"]
                    assert stats["liveBlocks"] >= 0 and stats["pending"] >= 0
                    assert (stats["liveBlockBytes"] is not None) == (mode == "telemetry")
                    if mode == "telemetry":
                        assert stats["liveBlockBytes"] >= 0 and stats["successfulAllocations"] >= stats["freed"]
                if phase == "pool-stopped":
                    assert not row["activeWorkers"], "Expected pool stop to release workers"
                if phase == "pool-restarted":
                    assert len(row["activeWorkers"]) >= 2
            assert len({proc["pid"] for proc in row["processes"]}) == len(row["processes"])
        expected_ordinals = list(range(1, (0 if mode == "idle" else env["rounds"]) + 1))
        assert [sample[0] for sample in all_batches] == expected_ordinals
        assert [endpoint[key] for key in ("round", "entries", "payloadBytes")] == [
            actual[-1][key] for key in ("round", "entries", "payloadBytes")
        ]
    assert {p["mode"] for p in complete["profiles"]} == set(profiles)
    return readonly


def total_process(row, field, kind=None):
    processes = [proc for proc in row["processes"] if kind is None or proc["type"] == kind]
    if not all(field in p for p in processes):
        return None
    return sum(proc[field] for proc in processes)


def v8_value(row, field, worker=False):
    v8 = row["v8"]
    if not v8:
        return None
    if not worker:
        p = v8["page"]
        return p.get(field) if p["status"] == "ok" else None
    items = [w for w in v8["workers"] if w["status"] == "ok"]
    if len(items) != len(row["activeWorkers"]) or not all(field in w for w in items):
        return None
    return sum(w[field] for w in items)


def snapshot(row):
    return {
        "elapsedMs": row["elapsedMs"], "round": row["round"], "entries": row["entries"],
        "payloadBytes": row["payloadBytes"],
        "browserPrivateBytes": total_process(row, "privateBytes"),
        "rendererPrivateBytes": total_process(row, "privateBytes", "renderer"),
        "rendererWorkingSetBytes": total_process(row, "workingSetBytes", "renderer"),
        "renderers": {str(proc["pid"]): {key: proc[key] for key in ("privateBytes", "workingSetBytes") if key in proc}
                      for proc in row["processes"] if proc["type"] == "renderer"},
        "pageV8UsedBytes": v8_value(row, "usedSize"),
        "workerV8UsedBytes": v8_value(row, "usedSize", True),
        "pageV8TotalBytes": v8_value(row, "totalSize"),
        "workerV8TotalBytes": v8_value(row, "totalSize", True),
        "pageV8BackingBytes": v8_value(row, "backingStorageSize"),
        "workerV8BackingBytes": v8_value(row, "backingStorageSize", True),
        "workers": len(row["activeWorkers"]),
        "stats": row["diagnostics"]["stats"] if row["diagnostics"] else None,
    }


def slope(x, y, scale):
    pairs = [((a, i), (b, j)) for (a, i), (b, j) in combinations(zip(x, y), 2)
             if b > a and i is not None and j is not None]
    return median((j - i) * scale / (b - a) for (a, i), (b, j) in pairs) if pairs else None


def pilot_delta(samples):
    fields = ("rendererPrivateBytes", "pageV8UsedBytes", "workerV8UsedBytes")
    look = {row["nominalMs"] // 1000: snapshot(row) for row in samples}
    early, late = (10, 15), (40, 45)
    if not all(second in look for second in early + late):
        return None
    return {field: median(look[s][field] for s in late) - median(look[s][field] for s in early)
            for field in fields if all(look[s][field] is not None for s in early + late)}


def shared_heap_summary(rows):
    if not rows or rows[0]["stats"] is None:
        return None
    values = {}
    for key in ("liveBlocks", "liveBlockBytes", "frontierBytes", "pending"):
        observed = [row["stats"][key] for row in rows if row["stats"][key] is not None]
        if observed:
            values[key] = {"minimum": min(observed), "maximum": max(observed), "median": median(observed)}
    if "liveBlockBytes" in values:
        values["liveBlockBytes"]["perMinute"] = slope(
            [row["elapsedMs"] for row in rows], [row["stats"]["liveBlockBytes"] for row in rows], 60000,
        )
    return values


def process_usage_delta(baseline, final):
    initial = {proc["pid"]: proc["cpuTime"] for proc in baseline["processes"]}
    return sum(proc["cpuTime"] - initial.get(proc["pid"], 0) for proc in final["processes"])


def summarize(env, profiles):
    result = {}
    for mode, rows in profiles.items():
        samples = [row for row in rows if row["phase"] == ACTIVE]
        life = {row["phase"]: snapshot(row) for row in rows if row["phase"] in LIFECYCLE}
        steady_floor = 120000 if env["seconds"] >= 600 else 10000 if env["seconds"] >= 30 else 0
        steady = [row for row in samples if row["nominalMs"] >= steady_floor]
        observed = [snapshot(row) for row in steady]
        names = ("browserPrivateBytes", "rendererPrivateBytes", "rendererWorkingSetBytes", "pageV8UsedBytes",
                 "workerV8UsedBytes", "workerV8TotalBytes", "workerV8BackingBytes")
        slopes = {name: {
            "bytesPerMinute": slope([row["elapsedMs"] for row in observed], [row[name] for row in observed], 60000),
            "bytesPerMillionEntries": slope([row["entries"] for row in observed], [row[name] for row in observed], 1000000),
        } for name in names}
        v8 = [row["v8"] for row in rows if row["v8"]]
        batches = [batch for row in samples for batch in row["batches"]]
        result[mode] = {
            "steadySharedHeap": shared_heap_summary(observed),
            "browserCpuSeconds": process_usage_delta(rows[0], samples[-1]),
            "p95DispatchLatenessMs": quantiles([row[1] for row in batches], n=20, method="inclusive")[-1]
                if len(batches) > 1 else None,
            "batchesDispatchedAfterNextSlot": sum(row[1] >= env["pulseMs"] for row in batches),
            "baseline": snapshot(rows[0]), "final": snapshot(samples[-1]), "samples": len(samples),
            "checkpointSamples": {
                str(row["nominalMs"] // 1000): snapshot(row) for row in samples
                if row["nominalMs"] // 1000 in env["checkpoints"] and row["nominalMs"] % 1000 == 0
            },
            "steadySinceMs": steady_floor, "steadyStart": observed[0] if observed else None,
            "slopes": slopes, "pilotDelta": pilot_delta(samples) if env["pilot"] else None, "lifecycle": life,
            "maxDispatchLatenessMs": max((row[1] for row in batches), default=None),
            "medianRoundTripMs": median(row[4] for row in batches) if batches else None,
            "privateRendererSamples": sum(total_process(row, "privateBytes", "renderer") is not None for row in samples),
            "workingSetRendererSamples": sum(total_process(row, "workingSetBytes", "renderer") is not None
                                             for row in samples),
            "activeWorkerCountSamples": dict(sorted(Counter(len(row["activeWorkers"]) for row in samples).items())),
            "workerV8Available": sum(w["status"] == "ok" for details in v8 for w in details["workers"]),
            "workerV8Expected": sum(len(row["activeWorkers"]) for row in rows if row["v8"]),
            "pageV8Available": sum(details["page"]["status"] == "ok" for details in v8),
            "pageV8Expected": len(v8),
        }
    return {
        "experiment": "H15", "seconds": env["seconds"], "modes": env["modes"],
        "minimumFreeSystemBytes": min(row["freeSystemBytes"] for rows in profiles.values() for row in rows),
        "profiles": result,
    }


def plot_measurement(env, profiles, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(2, 2, figsize=(11, 7.1), layout="constrained")
    fields = ("rendererPrivateBytes", "rendererWorkingSetBytes", "workerV8UsedBytes", "pageV8UsedBytes")
    titles = ("Renderer private bytes", "Renderer working set", "Worker V8 object heap", "Page V8 object heap")
    for mode, rows in profiles.items():
        samples = [row for row in rows if row["phase"] in ("baseline", ACTIVE)]
        x = [row["nominalMs"] / (1000 if env["pilot"] else 60000) for row in samples]
        data = [snapshot(row) for row in samples]
        for ax, field in zip(axes.flat, fields):
            values = [None if row[field] is None else row[field] / MIB for row in data]
            ax.plot(x, values, label=LABELS[mode], color=COLORS[mode], linewidth=1.5,
                    linestyle="--" if mode == "telemetry" else "-")
    for ax, title in zip(axes.flat, titles):
        ax.set(title=title, ylabel="MiB", xlabel="Seconds" if env["pilot"] else "Minutes")
        ax.grid(axis="y", alpha=.22)
        if not env["pilot"] and env["seconds"] >= 600:
            for checkpoint in env["checkpoints"]:
                ax.axvline(checkpoint / 60, color="#3f4b52", alpha=.25, linewidth=.8, linestyle=":")
    axes[0, 0].legend(fontsize=8, loc="best")
    fig.suptitle("H15 · Separate Edge processes and V8 isolates")
    fig.savefig(destination / ("pilot.png" if env["pilot"] else "memory.png"), dpi=160)
    plt.close(fig)


def plot_lifecycle(env, profiles, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    exposure = f"{env['seconds'] / 60:g} min" if env["seconds"] >= 60 else f"{env['seconds']} s"
    labels = [exposure, "Quiet", "Roots clear", "Pool stop", "Restart", "Page close"]
    if not all(any(row["phase"] == "context-closed" for row in rows) for rows in profiles.values()):
        return
    fig, axes = plt.subplots(1, 2, figsize=(11, 4.25), layout="constrained")
    for mode, rows in profiles.items():
        samples = [row for row in rows if row["phase"] in LIFECYCLE]
        final = next(row for row in reversed(rows) if row["phase"] == ACTIVE)
        data = [snapshot(row) for row in [final, *samples]]
        for ax, field in zip(axes, ("rendererPrivateBytes", "workerV8UsedBytes")):
            values = [None if row[field] is None else row[field] / MIB for row in data]
            ax.plot(range(len(data)), values, color=COLORS[mode], marker="o", label=LABELS[mode])
    for ax, title in zip(axes, ("Renderer private bytes", "Worker V8 object heap")):
        ax.set(title=title, ylabel="MiB")
        ax.set_xticks(range(len(labels)), labels, rotation=20, ha="right")
        ax.grid(axis="y", alpha=.22)
    axes[0].legend(fontsize=8)
    fig.suptitle("H15 · Memory after clearing roots, terminating workers and closing page")
    fig.savefig(destination / "lifecycle.png", dpi=160)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    env_bytes = (args.source / "environment.json").read_bytes()
    build_bytes = (args.source / "build.json").read_bytes()
    path = args.source / "trials.ndjson"
    raw = path.read_bytes() if path.exists() else gzip.decompress((args.source / "trials.ndjson.gz").read_bytes())
    env = json.loads(env_bytes)
    profiles = verify(env, build_bytes, raw)
    result = summarize(env, profiles)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(raw, mtime=0))
    (args.output / "summary.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    if args.plot:
        plot_measurement(env, profiles, args.output)
        plot_lifecycle(env, profiles, args.output)
    for mode, info in result["profiles"].items():
        print(f'H15 {mode}: {info["samples"]} samples, {info["final"]["entries"]:,} entries, '
              f'worker V8 {info["workerV8Available"]}/{info["workerV8Expected"]}')


if __name__ == "__main__":
    main()
