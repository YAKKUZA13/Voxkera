import argparse
from collections import Counter, defaultdict
from gzip import compress, decompress
from hashlib import sha256
import json
from itertools import chain
from math import ceil, isfinite
from pathlib import Path
from statistics import median, mean

QUEUE_MODES = ("transfer", "sab", "arv")
CROSS_CLOCK_TOLERANCE_MS = .025
COUNTER_MODES = ("shared", "sharded", "local")
LABEL = {"transfer": "postMessage + credits", "sab": "SAB ring", "arv": "ARV Channel",
         "shared": "One shared atomic", "sharded": "Padded atomics", "local": "Local + reduce"}
COLOR = {"transfer": "#3066be", "sab": "#087f5b", "arv": "#b45309",
         "shared": "#b45309", "sharded": "#3066be", "local": "#087f5b"}


def describe(values):
    data = sorted(values)
    assert data and all(isfinite(x) for x in data)
    return {
        "n": len(data), "p50": median(data), "p95": data[ceil(.95 * len(data)) - 1],
        "p99": data[ceil(.99 * len(data)) - 1], "max": data[-1],
    }


def validate(raw, env, build_bytes):
    assert sha256(build_bytes).hexdigest() == env["buildSha256"]
    build = json.loads(build_bytes)
    assert build["workerEntries"] == ["produce", "consume"]
    assert build["helpers"].get("newStruct") or build["helpers"].get("sharedStruct")
    rows = iter(json.loads(line) for line in raw.splitlines() if line)
    gates = []
    flows = defaultdict(dict)
    counters = defaultdict(lambda: defaultdict(list))
    for mode in env["queueModes"]:
        gate = next(rows)
        assert gate == {"phase": "gate", "mode": mode, "fullBeforeClose": 4,
                        "sent": 4, "rejected": 1, "drained": [4], "receiverAfterClose": 0}
        gates.append(gate)
    assert len(env["queueOrder"]) == env["blocks"] == len(env["counterOrder"])
    for block, groups in enumerate(env["queueOrder"]):
        expected = {(mode, lanes) for mode in env["queueModes"] for lanes in env["laneCounts"]}
        assert {(group["mode"], group["lanes"]) for group in groups} == expected
        assert len(groups) == len(expected)
        for group in groups:
            assert sorted((c["capacity"], c["workload"]) for c in group["cases"]) == sorted(
                (c["capacity"], c["workload"]) for c in env["cases"])
            for case in group["cases"]:
                row = next(rows)
                mode, lanes, count = group["mode"], group["lanes"], case["count"]
                assert all(row[field] == value for field, value in {
                    "phase": "queue", "mode": mode, "lanes": lanes, "block": block, **case,
                }.items())
                got = row["received"]
                assert got["drained"] and got["counts"] == [count] * lanes
                assert len(row["producers"]) == lanes
                n = ceil(count / env["samplesEvery"])
                t0, close, stop = (row[k] for k in ("startedAt", "closingAt", "closedAt"))
                assert t0 < got["finishedAt"] <= stop and t0 < close <= stop
                assert row["workerPeak"] >= lanes + 1 and row["openMs"] >= 0
                if mode != "arv":
                    assert row["workerPeak"] == lanes + 1
                for producer in row["producers"]:
                    assert producer["sent"] == count and not producer["closed"]
                    assert t0 < producer["finishedAt"] <= close
                    assert len(producer["waits"]) == n and all(0 <= w <= stop - t0 for w in producer["waits"])
                assert len(got["depths"]) == len(got["latencies"]) == n * lanes
                assert all(isinstance(d, int) and 0 <= d <= case["capacity"] for d in got["depths"])
                assert Counter(p for p, _ in got["latencies"]) == Counter({p: n for p in range(lanes)})
                assert all(-CROSS_CLOCK_TOLERANCE_MS <= lag <= stop - t0 + CROSS_CLOCK_TOLERANCE_MS
                           for _, lag in got["latencies"])
                key = (mode, lanes, case["capacity"], case["workload"])
                assert block not in flows[key]
                flows[key][block] = row
        cfgs = env["counterOrder"][block]
        assert Counter((cfg["mode"], cfg["lanes"]) for cfg in cfgs) == Counter({
            (mode, lanes): env["counterParallel"] for mode in env["counterModes"] for lanes in env["counterLanes"]
        })
        for cfg in cfgs:
            row = next(rows)
            assert all(row[k] == value for k, value in {"phase": "counter", "block": block, **cfg}.items())
            lanes, amount = cfg["lanes"], cfg["amount"]
            assert amount == env["counterAmount"]
            total = sum(amount + (amount + (lane & 1)) // 2 for lane in range(lanes))
            assert row["result"] == row["expected"] == total
            assert row["wallMs"] > 0 and 0 <= row["reduceMs"] <= row["wallMs"]
            assert 0 <= row["kernelMs"] <= row["wallMs"] + .025
            counters[(cfg["mode"], lanes)][block].append(row)
    assert next(rows, None) is None
    return gates, flows, counters


def summarize(gates, flows, counters, env):
    queue = {}
    detail = {}
    for key, blocks in sorted(flows.items()):
        mode, lanes, cap, work = key
        assert len(blocks) == env["blocks"]
        records = list(blocks.values())
        rates = {b: r["count"] * lanes * 1000 / (r["received"]["finishedAt"] - r["startedAt"])
                 for b, r in blocks.items()}
        label = f"{mode}/{lanes}/{cap}/{work}"
        detail[label] = rates
        queue[label] = {
            "throughputPerSecond": describe(rates.values()),
            "latencyMs": describe(lag for row in records for _, lag in row["received"]["latencies"]),
            "sendMs": describe(chain.from_iterable(p["waits"] for row in records for p in row["producers"])),
            "depthAfterReceive": describe(chain.from_iterable(r["received"]["depths"] for r in records)),
            "depthMean": mean(d for r in records for d in r["received"]["depths"]),
            "closeMs": describe(r["closedAt"] - r["closingAt"] for r in records),
            "openMs": describe(r["openMs"] for r in records),
            "workerPoolPeaks": sorted({r["workerPeak"] for r in records}),
            "accepted": sum(sum(r["received"]["counts"]) for r in records),
            "perProducer": [{
                "id": lane, "accepted": sum(r["received"]["counts"][lane] for r in records),
                "latencyMs": describe(lag for r in records for p, lag in r["received"]["latencies"] if p == lane),
                "sendMs": describe(chain.from_iterable(r["producers"][lane]["waits"] for r in records)),
                "throughputPerSecond": describe(r["count"] * 1000 / (r["producers"][lane]["finishedAt"] - r["startedAt"])
                                                for r in records),
            } for lane in range(lanes)],
            "ratesByBlock": rates,
        }
    comparisons = {}
    for _, lanes, cap, work in sorted(flows):
        lookup = f"{lanes}/{cap}/{work}"
        if lookup in comparisons:
            continue
        a = detail[f"arv/{lookup}"]
        pair = {}
        for mode in ("sab", "transfer"):
            b = detail[f"{mode}/{lookup}"]
            ratios = [a[block] / b[block] for block in a]
            pair[f"arv/{mode}"] = {"rateRatio": describe(ratios), "arvWins": sum(r > 1 for r in ratios)}
        comparisons[lookup] = pair
    counter = {}
    for (mode, lanes), blocks in sorted(counters.items()):
        assert len(blocks) == env["blocks"]
        data = list(chain.from_iterable(blocks.values()))
        counter[f"{mode}/{lanes}"] = {
            "wallMs": describe(row["wallMs"] for row in data),
            "kernelMs": describe(row["kernelMs"] for row in data),
            "reduceMs": describe(row["reduceMs"] for row in data),
            "updatesPerSecond": describe(row["amount"] * lanes * 1000 / row["wallMs"] for row in data),
        }
    return {
        "audit": {"blocks": env["blocks"], "closeGates": len(gates), "flows": sum(map(len, flows.values())),
                  "acceptedMessages": sum(c["accepted"] for c in queue.values()),
                  "sampledMessages": sum(c["latencyMs"]["n"] for c in queue.values()),
                  "negativeClockDeltas": sum(lag < 0 for data in flows.values() for row in data.values()
                                             for _, lag in row["received"]["latencies"]),
                  "counterTrials": sum(len(rows) for data in counters.values() for rows in data.values())},
        "closeGates": gates, "queues": queue, "pairwise": comparisons, "counters": counter,
    }


def plot(result, env, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, axes = plt.subplots(2, 2, figsize=(11, 6.7), sharey="row", layout="constrained")
    workloads = [s["workload"] for s in env["scenarios"]]
    for col, capacity in enumerate((min(env["sizes"]), max(env["sizes"]))):
        for row, metric in enumerate(("throughputPerSecond", "latencyMs")):
            ax = axes[row][col]
            for j, mode in enumerate(QUEUE_MODES):
                x = [i + (j - 1) * .23 for i in range(len(workloads))]
                data = [result["queues"][f"{mode}/4/{capacity}/{work}"][metric] for work in workloads]
                values = [d["p50"] / 1000 if row == 0 else d["p99"] for d in data]
                ax.bar(x, values, width=.21, color=COLOR[mode], label=LABEL[mode])
            ax.set_xticks(range(len(workloads)), ["Steady", "Bursts", "Slow consumer"])
            ax.set_title(f"Four producers · capacity {capacity}")
            if col == 0:
                ax.set_ylabel("Median throughput, thousands/s" if row == 0 else "Offer to receive p99, ms")
            ax.set_axisbelow(True)
            ax.grid(axis="y", alpha=.2)
    axes[0][0].legend(fontsize=8, loc="best")
    fig.suptitle("H14 · Bounded queues under load")
    fig.savefig(output / "queues.png", dpi=160)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(7.8, 4.5), layout="constrained")
    lanes = env["counterLanes"]
    for mode in COUNTER_MODES:
        values = [result["counters"][f"{mode}/{n}"]["updatesPerSecond"]["p50"] / 1e6 for n in lanes]
        ax.plot(lanes, values, color=COLOR[mode], marker="o", label=LABEL[mode])
    ax.set(title="H14 · Contention and reduction", xlabel="Workers",
           ylabel="Median updates/s, millions", yscale="log", xticks=lanes)
    ax.grid(axis="y", alpha=.2)
    ax.legend(fontsize=8)
    fig.savefig(output / "contention.png", dpi=160)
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
    raw = path.read_bytes() if path.exists() else decompress((args.source / "trials.ndjson.gz").read_bytes())
    env = json.loads(env_bytes)
    result = summarize(*validate(raw, env, build_bytes), env)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(compress(raw, mtime=0))
    (args.output / "summary.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    if args.plot:
        plot(result, env, args.output)
    print(json.dumps(result["audit"], indent=2))


if __name__ == "__main__":
    main()
