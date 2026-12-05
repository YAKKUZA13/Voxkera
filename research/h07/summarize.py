import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median

MIB = 1024 ** 2
RESERVE = 256 * MIB
SIZES = (32, 512, 8192)
CYCLIC_NODES_PER_ROUND = 12


def describe(values):
    if not values:
        return None
    ordered = sorted(values)
    return {
        "median": median(ordered),
        "p95": ordered[math.ceil(0.95 * len(ordered)) - 1] if len(ordered) >= 40 else None,
        "p99": ordered[math.ceil(0.99 * len(ordered)) - 1] if len(ordered) >= 100 else None,
        "min": ordered[0], "max": ordered[-1], "n": len(ordered),
    }


def allocations(round_number, count, cyclic):
    children = count // 16 + 1
    cyclic_nodes = CYCLIC_NODES_PER_ROUND if cyclic else 0
    return (
        2 * (count + children) + cyclic_nodes,
        16 * sum(SIZES[(round_number + i) % len(SIZES)] for i in range(count))
        + 512 * children + cyclic_nodes * 64,
    )


def check_stats(stats, build, *, may_fail=False):
    allocated = stats["allocated"]
    successful = stats["successfulAllocations"]
    live_bytes = stats["liveBlockBytes"]
    if (
        stats["reservedBytes"] != RESERVE or not 0 <= stats["frontierBytes"] <= RESERVE
        or stats["pending"] < 0 or stats["freed"] < 0 or stats["liveBlocks"] < 0
        or stats["liveBlocks"] != (allocated if successful is None else successful) - stats["freed"]
    ):
        raise ValueError(f"Invalid heap stats: {stats}")
    if build == "stock":
        if successful is not None or live_bytes is not None:
            raise ValueError("The stock runtime exposed telemetry counters")
    elif (
        successful is None or live_bytes is None or not 0 <= live_bytes <= stats["frontierBytes"]
        or (not may_fail and successful != allocated) or (may_fail and allocated - successful != 1)
    ):
        raise ValueError(f"Invalid allocator instrumentation: {stats}")


def check_gate(row):
    build = row["build"]
    result = row["result"]
    cleanup = row["cleanup"]
    if row["status"] != "pass" or cleanup["collection"]["blocks"] != 3:
        raise ValueError("Gate failed to release its rooted cycle")
    if row["gate"] == "lifetime-cycles":
        for stage in ("baseline", "afterExceptions", "cyclesBefore", "cyclesAfter"):
            check_stats(result[stage], build)
        base = result["baseline"]
        after = result["afterExceptions"]
        before_cycles = result["cyclesBefore"]
        after_cycles = result["cyclesAfter"]
        if (
            result["exceptions"] != 16 or not result["retainedCycleVerified"] or result["cycleSweep"]["blocks"] != 6
            or base["liveBlocks"] != after["liveBlocks"] or base["liveBlocks"] != after_cycles["liveBlocks"]
            or before_cycles["liveBlocks"] - after_cycles["liveBlocks"] != 18
            or base["liveBlockBytes"] != after["liveBlockBytes"] or base["liveBlockBytes"] != after_cycles["liveBlockBytes"]
        ):
            raise ValueError(f"Lifetime or cycle invariant failed: {row}")
    elif row["gate"] == "exhaustion":
        limit = result["result"]
        check_stats(result["before"], build)
        check_stats(limit["atLimit"], build, may_fail=True)
        check_stats(result["after"], build, may_fail=True)
        if (
            not limit["recovered"] or "shared heap is full" not in limit["failure"]
            or limit["blockBytes"] != 32 * MIB or not 1 <= limit["count"] < RESERVE // limit["blockBytes"]
            or result["after"]["liveBlocks"] - result["before"]["liveBlocks"] != (1 if build == "stock" else 0)
            or result["after"]["liveBlockBytes"] != result["before"]["liveBlockBytes"]
        ):
            raise ValueError(f"Exhaustion did not preserve the retained objects: {row}")
    else:
        raise ValueError(f"Unexpected gate: {row}")


def check_profile(rows, config, env, partial):
    name = config["name"]
    if rows[0]["phase"] != "open":
        raise ValueError(f"{name} has no opening snapshot")
    build = config["build"]
    duration = config["seconds"] * 1000
    check_stats(rows[0]["stats"], build)
    previous_round = 0
    previous_sample = -1
    entries = 0
    bytes_created = 0
    collected = 0
    last_sweep = 0
    checkpoints = []
    samples = []
    sweeps = []
    complete = None
    for row in rows[1:]:
        if complete is not None:
            raise ValueError(f"Unexpected record after closing {name}")
        if row["phase"] == "sweep":
            expected = (row["round"] - last_sweep) * CYCLIC_NODES_PER_ROUND
            if (
                not config["periodic"] or expected <= 0 or row["expected"] != expected
                or row["blocks"] != expected or row["durationMs"] < 0
                or row["before"]["checkedRoots"] != row["after"]["checkedRoots"]
            ):
                raise ValueError(f"Cycle collection invariant failed: {row}")
            check_stats(row["before"]["stats"], build)
            check_stats(row["after"]["stats"], build)
            last_sweep = row["round"]
            collected += row["blocks"]
            sweeps.append(row)
            continue
        if row["phase"] == "complete":
            expected = (row["round"] - last_sweep) * CYCLIC_NODES_PER_ROUND + 3 if config["cyclic"] else 0
            after = row["cleanup"]["after"]
            check_stats(after, build)
            if (
                not samples or not samples[-1]["final"] or row["round"] != previous_round
                or row["elapsedMs"] < duration or row["expectedCleanup"] != expected
                or row["cleanup"]["collection"]["blocks"] != expected
            ):
                raise ValueError(f"Final cleanup did not return to the slot array: {row}")
            complete = row
            continue
        if row["phase"] != "sample":
            raise ValueError(f"Run did not succeed: {row}")
        check_stats(row["stats"], build)
        expected_roots = 2 * (min(row["round"], 8) + min(row["round"], 48))
        if (
            row["elapsedMs"] <= previous_sample or row["round"] < previous_round
            or row["checkedRoots"] != expected_roots or row["totalCollected"] != collected
            or len(row["window"]) != row["round"] - previous_round or row["workers"] < 2
        ):
            raise ValueError(f"Invalid profile sample: {row}")
        for round_number, pulse in enumerate(row["window"], previous_round + 1):
            batch = env["pulseCounts"][(round_number - 1) % len(env["pulseCounts"])]
            expected_entries, expected_bytes = allocations(round_number, batch, config["cyclic"])
            if (
                pulse["count"] != batch or pulse["entries"] != expected_entries or pulse["payloadBytes"] != expected_bytes
                or not math.isfinite(pulse["roundTripMs"]) or not math.isfinite(pulse["kernelMs"])
                or not 0 <= pulse["kernelMs"] <= pulse["roundTripMs"]
            ):
                raise ValueError(f"Invalid pulse {name}/{round_number}: {pulse}")
            entries += pulse["entries"]
            bytes_created += pulse["payloadBytes"]
        if row["entries"] != entries or row["payloadBytes"] != bytes_created:
            raise ValueError(f"Invalid cumulative totals for {name}")
        for checkpoint in row["checkpoints"]:
            if checkpoint * 1000 > row["elapsedMs"] or checkpoint * 1000 <= previous_sample:
                raise ValueError(f"Invalid wall clock checkpoint for {name}")
        checkpoints.extend(row["checkpoints"])
        previous_round = row["round"]
        previous_sample = row["elapsedMs"]
        samples.append(row)

    planned = sorted(set([point for point in env["checkpoints"] if point <= config["seconds"]] + [config["seconds"]]))
    if (complete or not partial) and (not complete or checkpoints != planned):
        raise ValueError(f"{name} has not completed all wall clock checkpoints")
    return {"opening": rows[0], "samples": samples, "sweeps": sweeps, "complete": complete}


def validate(raw, env, build_bytes, partial):
    if hashlib.sha256(build_bytes).hexdigest() != env["buildSha256"]:
        raise ValueError("Build manifest hash does not match the run")
    rows = [json.loads(line) for line in raw.splitlines() if line]
    configs = {item["name"]: item for item in env["profiles"]}
    gates = {}
    profiles = defaultdict(list)
    host = []
    for row in rows:
        if row["phase"] == "gate":
            key = row["build"], row["gate"]
            if key in gates:
                raise ValueError(f"Duplicate gate: {key}")
            check_gate(row)
            gates[key] = row
        elif row["phase"] == "host-memory":
            host.append(row)
        elif row["profile"] in configs:
            profiles[row["profile"]].append(row)
        else:
            raise ValueError(f"Unexpected row: {row}")
    expected_gates = {(build, gate) for build in ("stock", "telemetry") for gate in ("lifetime-cycles", "exhaustion")}
    if not partial and (gates.keys() != expected_gates or profiles.keys() != configs.keys()):
        raise ValueError("Missing validation contexts")
    profiles = {name: check_profile(events, configs[name], env, partial) for name, events in profiles.items()}
    return rows, profiles, list(gates.values()), host


def stable_growth(samples, limits):
    if not samples or samples[-1]["stats"]["liveBlockBytes"] is None or samples[-1]["elapsedMs"] < 180000:
        return None
    start = [row["stats"]["liveBlockBytes"] for row in samples if 60000 <= row["elapsedMs"] < 120000]
    horizon = samples[-1]["elapsedMs"]
    tail = [row["stats"]["liveBlockBytes"] for row in samples if row["elapsedMs"] >= horizon - 60000]
    buckets = defaultdict(list)
    for row in samples:
        if row["elapsedMs"] >= 60000:
            buckets[int(row["elapsedMs"] // 60000)].append(row["stats"]["liveBlockBytes"])
    points = [(minute, median(values)) for minute, values in sorted(buckets.items()) if len(values) >= 6]
    slopes = [(b - a) / (j - i) for index, (i, a) in enumerate(points) for j, b in points[index + 1:]]
    if not start or not tail or not slopes:
        return None
    delta = median(tail) - median(start)
    permitted = max(limits["bytes"], limits["fraction"] * median(start))
    slope = median(slopes)
    return {
        "baselineMedianBytes": median(start), "lastMinuteMedianBytes": median(tail), "deltaBytes": delta,
        "allowedIncreaseBytes": permitted, "slopeBytesPerMinute": slope,
        "withinCriterion": delta <= permitted and slope <= limits["slopeBytesPerMinute"],
    }


def summarize(profiles, gates, host, env):
    result = {}
    for name, data in profiles.items():
        samples = data["samples"]
        sweeps = data["sweeps"]
        pulses = [pulse for sample in samples for pulse in sample["window"]]
        stages = [row["stats"] for row in samples] + [stage["stats"] for row in sweeps for stage in (row["before"], row["after"])]
        if not stages:
            continue
        last = samples[-1]
        cleanup = data["complete"]["cleanup"] if data["complete"] else None
        observations = {
            metric: describe([stage[metric] for stage in stages if stage[metric] is not None])
            for metric in ("liveBlockBytes", "liveBlocks", "frontierBytes", "pending")
        }
        by_count = {
            count: {metric: describe([pulse[metric] for pulse in pulses if pulse["count"] == count])
                    for metric in ("roundTripMs", "kernelMs")}
            for count in env["pulseCounts"]
        }
        time_marks = [0, *(row["elapsedMs"] for row in samples)]
        result[name] = {
            "completed": cleanup is not None, "elapsedMs": last["elapsedMs"], "rounds": last["round"],
            "entries": last["entries"], "payloadBytes": last["payloadBytes"],
            "entriesPerSecond": last["entries"] * 1000 / last["elapsedMs"],
            "paceCoverage": last["round"] * env["pulseMs"] / last["elapsedMs"],
            "maxSampleGapMs": max(b - a for a, b in zip(time_marks, time_marks[1:])),
            "successfulBlockAllocations": last["stats"]["successfulAllocations"],
            "stats": observations, "workers": describe([row["workers"] for row in samples]),
            "v8UsedBytes": describe([row["jsHeap"]["usedSize"] for row in samples]),
            "v8TotalBytes": describe([row["jsHeap"]["totalSize"] for row in samples]),
            "cycleCollectionMs": describe([row["durationMs"] for row in sweeps]),
            "cyclesCollected": sum(row["blocks"] for row in sweeps), "byPulseCountMs": by_count,
            "growth": stable_growth(samples, env["growthLimit"]), "cleanup": cleanup,
            "cleanupReturnedToSlotArray": (
                cleanup["after"]["pending"] == 0 and cleanup["after"]["liveBlocks"] == 1
            ) if cleanup else None,
            "checkpoints": [
                {name: value for name, value in sample.items() if name not in ("window", "phase", "profile")}
                for sample in samples if sample["checkpoints"]
            ],
        }
    host_ok = [row for row in host if row.get("status") == "pass" and all("privateBytes" in p for p in row["processes"])]
    host_after_controls = [row for row in host_ok if row["elapsedMs"] >= 120000]
    measurements = []
    for row in host_after_controls:
        renderers = {p["pid"]: p["privateBytes"] for p in row["processes"] if p["type"] == "renderer"}
        measurements.append({
            "elapsedMs": row["elapsedMs"],
            "privateBytes": sum(p["privateBytes"] for p in row["processes"]),
            "workingSetBytes": sum(p["workingSetBytes"] for p in row["processes"]),
            "rendererPrivateBytes": renderers,
        })
    return {
        "profiles": result, "gates": gates, "hostMemory": {
            "samples": len(host), "completeSamples": len(host_ok),
            "firstAfterControls": measurements[0] if measurements else None,
            "lastAfterControls": measurements[-1] if measurements else None,
            "browserPrivateBytes": describe([sum(p["privateBytes"] for p in row["processes"]) for row in host_ok]),
            "browserWorkingSetBytes": describe([sum(p["workingSetBytes"] for p in row["processes"]) for row in host_ok]),
            "privateBytesAfterControls": describe([
                sum(p["privateBytes"] for p in row["processes"]) for row in host_after_controls
            ]),
            "workingSetAfterControls": describe([
                sum(p["workingSetBytes"] for p in row["processes"]) for row in host_after_controls
            ]),
        },
    }


def plot(profiles, host, destination):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    colors = {"acyclic": "#2563eb", "cycles": "#047857", "cycles-off": "#b45309", "stock-control": "#64748b"}
    labels = {"acyclic": "Acyclic", "cycles": "Periodic cycle collection",
              "cycles-off": "Cycles without collection", "stock-control": "Stock control"}
    figure, axes = plt.subplots(2, 2, figsize=(12, 8), layout="constrained")
    for name in ("acyclic", "cycles"):
        samples = profiles[name]["samples"]
        sweeps = profiles[name]["sweeps"]
        minutes = [row["elapsedMs"] / 60000 for row in samples]
        axes[0][0].plot(minutes, [row["stats"]["liveBlockBytes"] / MIB for row in samples],
                        linewidth=0.9, color=colors[name], label=labels[name])
        axes[0][1].plot(minutes, [row["stats"]["frontierBytes"] / MIB for row in samples],
                        linewidth=1.2, color=colors[name], label=labels[name])
        if sweeps:
            axes[1][1].scatter([row["elapsedMs"] / 60000 for row in sweeps],
                               [row["durationMs"] for row in sweeps], s=7, alpha=.65, color=colors[name])
    for name in ("acyclic", "cycles", "cycles-off", "stock-control"):
        if name not in profiles:
            continue
        samples = [row for row in profiles[name]["samples"] if row["elapsedMs"] <= 65000]
        times = [row["elapsedMs"] / 1000 for row in samples]
        counts = [row["stats"]["liveBlocks"] for row in samples]
        ending = profiles[name]["complete"]
        if ending and ending["elapsedMs"] <= 65000:
            times.append(ending["elapsedMs"] / 1000)
            counts.append(ending["cleanup"]["after"]["liveBlocks"])
        axes[1][0].plot(times, counts, marker=".", linewidth=1.15, color=colors[name], label=labels[name])
    axes[0][0].set(title="Net allocator live bytes", xlabel="Elapsed minutes", ylabel="MiB")
    axes[0][1].set(title="Allocator frontier", xlabel="Elapsed minutes", ylabel="MiB")
    axes[1][0].set(title="First minute and control cleanup", xlabel="Elapsed seconds", ylabel="Live blocks")
    axes[1][1].set(title="Cycle collector pause", xlabel="Elapsed minutes", ylabel="Milliseconds")
    for ax in axes.flat:
        ax.grid(axis="y", alpha=.22)
    axes[0][0].legend(fontsize=8, loc="lower right")
    axes[1][0].legend(fontsize=8, loc="upper left")
    figure.suptitle("H07 · Allocation churn and reference reclamation")
    figure.savefig(destination / "memory.png", dpi=160)
    plt.close(figure)

    usable = [row for row in host if row.get("status") == "pass" and all("privateBytes" in p for p in row["processes"])]
    if not usable:
        return
    figure, axes = plt.subplots(1, 3, figsize=(14, 4), layout="constrained")
    for name in ("acyclic", "cycles"):
        rows = profiles[name]["samples"]
        axes[0].plot([row["elapsedMs"] / 60000 for row in rows],
                     [row["jsHeap"]["usedSize"] / MIB for row in rows], linewidth=.75, label=labels[name], color=colors[name])
    for key, label in [("privateBytes", "Private bytes"), ("workingSetBytes", "Working set")]:
        axes[1].plot([row["elapsedMs"] / 60000 for row in usable],
                     [sum(p[key] for p in row["processes"]) / MIB for row in usable], linewidth=1.2, label=label)
    renderers = defaultdict(list)
    for row in usable:
        for process in row["processes"]:
            if process["type"] == "renderer":
                renderers[process["pid"]].append((row["elapsedMs"] / 60000, process["privateBytes"] / MIB))
    for pid, values in sorted(renderers.items()):
        if values[-1][0] >= min(2, usable[-1]["elapsedMs"] / 60000):
            minutes, private_mib = zip(*values)
            axes[2].plot(minutes, private_mib, linewidth=1.2, label=f"PID {pid}")
    axes[0].set(title="Page V8 used heap", xlabel="Elapsed minutes", ylabel="MiB")
    axes[1].set(title="All benchmark browser processes", xlabel="Elapsed minutes", ylabel="MiB")
    axes[2].set(title="Long-lived renderer private bytes", xlabel="Elapsed minutes", ylabel="MiB")
    for ax in axes:
        if ax.lines:
            ax.legend(fontsize=8)
        ax.grid(axis="y", alpha=.22)
    figure.savefig(destination / "process-memory.png", dpi=160)
    plt.close(figure)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--partial", action="store_true", help="summarize the observed prefix during a running soak")
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    env_bytes = (args.source / "environment.json").read_bytes()
    build_bytes = (args.source / "build.json").read_bytes()
    raw_path = args.source / "trials.ndjson"
    raw = raw_path.read_bytes() if raw_path.exists() else gzip.decompress((args.source / "trials.ndjson.gz").read_bytes())
    if args.partial and not raw.endswith(b"\n"):
        raw = raw[:raw.rfind(b"\n") + 1]
    env = json.loads(env_bytes)
    rows, profiles, gates, host = validate(raw, env, build_bytes, args.partial)
    summary = summarize(profiles, gates, host, env)
    summary["audit"] = {
        "partial": args.partial, "rawRows": len(rows), "gates": len(gates),
        "completedProfiles": sum(data["complete"] is not None for data in profiles.values()),
    }
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(raw, mtime=0))
    (args.output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    if args.plot:
        plot(profiles, host, args.output)
    print(json.dumps(summary["audit"], indent=2))


if __name__ == "__main__":
    main()
