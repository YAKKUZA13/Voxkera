import argparse
from collections import defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
from statistics import median


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def expected(count, seed):
    mask = 2**32 - 1
    multiplier, constant = 1664525, 1013904223
    value = seed
    while count:
        if count & 1:
            value = (value * multiplier + constant) & mask
        constant = (constant * multiplier + constant) & mask
        multiplier = multiplier * multiplier & mask
        count >>= 1
    return value if value < 2**31 else value - 2**32


def stats(values):
    data = sorted(values)
    if not data:
        return None
    return {"n": len(data), "p50": median(data), "p95": data[math.ceil(0.95 * len(data)) - 1],
            "p99": data[math.ceil(0.99 * len(data)) - 1], "max": data[-1]}


def verify_gate(row, seed):
    name = row["gate"]
    before, after, data = (row[key] for key in ("before", "after", "evidence"))
    require(after["active"] == after["queued"] == 0, f"{name}: pending task or queue")
    if name != "hard-stop":
        require(after["published"] - before["published"] == (name == "generation"), f"{name}: unexpected publication")
    if name in ("before-submit", "queued", "running", "before-publish"):
        job = data["job"]
        require(job["status"] == "cancelled" and not job["error"], f"{name}: unexpected terminal status")
        require(job["dispatched"] == (name in ("running", "before-publish")), f"{name}: unexpected dispatch")
        if name != "before-publish":
            require(not data["duplicate"], f"{name}: duplicate cancellation accepted")
        if name in ("running", "before-publish"):
            steps = 128 if name == "running" else 1024
            require(data["accepted"] and job["done"] == job["atRequest"] == steps
                    and job["value"] == expected(steps, seed), f"{name}: wrong cancellation point")
        if name == "queued":
            require(data["accepted"] and data["leader"]["status"] == "cancelled" and data["leader"]["done"] == 0,
                    "Queue holder did not settle")
    elif name == "generation":
        old, fresh = data["stale"], data["current"]
        generation = data["generation"]
        require(old["status"] == "stale" and old["done"] == 1024 and old["generation"] < generation
                and fresh["status"] == "published" and fresh["generation"] == generation
                and fresh["value"] == expected(1024, seed + 1)
                and after["last"] == {"generation": generation, "value": fresh["value"]}, "Stale generation published")
    elif name == "channel":
        require(data["value"] == {"open": False, "value": None} and data["progress"] == 1, "Channel close failed")
    elif name == "hard-stop":
        require(data["oldProgress"] == 0 and bool(data["stopped"]["error"]) and data["stopAckMs"] >= 0
                and data["restartMs"] >= 0 and data["value"] == {"open": True, "value": 41}
                and after["published"] == 0, "Hard stop or recovery failed")
    elif name == "close":
        require(after["closed"] and data["duplicate"] and data["active"]["done"] == 128
                and all(data[phase]["status"] == "closed" for phase in ("active", "pending", "after"))
                and not (data["pending"]["dispatched"] or data["after"]["dispatched"]), "Cooperative close failed")
    else:
        raise ValueError(f"Unknown gate {name}")


def audit(rows, env):
    items = iter(rows)
    timed = defaultdict(list)
    gated = defaultdict(list)
    resources = []
    stock_api = {}
    bench_length, cancel_length, seed = (env[field] for field in ("benchLength", "cancelLength", "seed"))

    def consume(block, mode, phase):
        row = next(items)
        require((row["block"], row["mode"], row["phase"]) == (block, mode, phase), "Trial order changed")
        return row

    for block, options in enumerate(env["order"]):
        for mode in options["modes"]:
            opened = consume(block, mode, "open")
            api = ["run", "start", "stop"] if mode == "arv" else ["postMessage", "terminate"]
            require(opened["stockApi"] == api, "Stock API changed")
            stock_api[mode] = api
            for phase, strides in (("checkpoint", options["strides"]), ("cancel", options["cancelStrides"])):
                for stride in strides:
                    row = consume(block, mode, phase)
                    require(row["stride"] == stride and len(row["values"]) == env["sampleCount"], "Timing matrix changed")
                    for value in row["values"]:
                        require(value["dispatched"] and not value["error"] and value["kernelMs"] >= 0
                                and value["kernelMs"] <= value["dispatchMs"] + 0.05, "Invalid timing")
                        require(value["value"] == expected(value["done"], seed), "Invalid computed prefix")
                        if phase == "checkpoint":
                            checks = math.ceil(bench_length / stride) + 1 if stride else 0
                            require(value["status"] == "published" and value["done"] == bench_length
                                    and value["checks"] == checks and value["ackMs"] is None, "Invalid completed task")
                        elif value["late"]:
                            require(value["done"] == cancel_length, "Invalid late request")
                        else:
                            require(value["status"] == "cancelled" and value["ackMs"] >= 0
                                    and stride <= value["atRequest"] < cancel_length
                                    and 0 <= value["done"] - value["atRequest"] <= stride, "Invalid cancellation")
                    timed[(mode, phase, stride)].append(row)
            for gate in env["gates"]:
                row = consume(block, mode, "gate")
                require(row["gate"] == gate, "Gate matrix changed")
                verify_gate(row, seed)
                gated[(mode, gate)].append(row)
            row = consume(block, mode, "close")
            final = row["resources"]["scheduler"]
            require(row["active"] == final["active"] == final["queued"] == 0 and final["closed"] and row["peak"] >= 1,
                    "Lifecycle gate failed")
            resources.append(row)
    require(next(items, None) is None, "Unexpected extra data")
    return timed, gated, resources, stock_api


def summarize(timed, gated, resources, stock_api, env):
    checkpoint = {}
    cancellation = {}
    for (mode, phase, stride), rows in timed.items():
        key = f"{mode}/{stride}"
        data = [value for row in rows for value in row["values"]]
        if phase == "checkpoint":
            baseline = timed[(mode, phase, 0)]
            ratios = [median(v["kernelMs"] for v in row["values"]) / median(v["kernelMs"] for v in base["values"])
                      for row, base in zip(rows, baseline, strict=True)]
            checkpoint[key] = {"kernelMs": stats([v["kernelMs"] for v in data]),
                               "elapsedMs": stats([v["elapsedMs"] for v in data]),
                               "kernelRatio": stats(ratios)}
        else:
            eligible = [v for v in data if not v["late"]]
            cancellation[key] = {"late": len(data) - len(eligible), "samples": len(data),
                                 "ackMs": stats([v["ackMs"] for v in eligible]),
                                 "checkpointOverrun": stats([v["done"] - v["atRequest"] for v in eligible])}
    stop = {}
    for mode in env["modes"]:
        evidence = [row["evidence"] for row in gated[(mode, "hard-stop")]]
        stop[mode] = {field: stats([row[field] for row in evidence]) for field in ("stopAckMs", "restartMs")}
    return {
        "audit": {"blocks": env["blocks"], "contexts": len(resources),
                  "gates": sum(map(len, gated.values())), "timedTasks": sum(len(row["values"]) for data in timed.values() for row in data)},
        "stockApi": stock_api, "checkpoints": checkpoint, "cancellation": cancellation, "hardStop": stop,
        "workers": {mode: {"peak": sorted({r["peak"] for r in resources if r["mode"] == mode}), "activeAfterClose": 0}
                    for mode in env["modes"]},
    }


def plot(report, env, output):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    fig, axes = plt.subplots(1, 3, figsize=(12, 4), layout="constrained")
    colors = {"native": "#2563eb", "arv": "#087f5b"}
    for mode in env["modes"]:
        label = "Web Worker" if mode == "native" else "ARV"
        keys = [f"{mode}/{stride}" for stride in env["strides"]]
        x = range(len(keys))
        axes[0].plot(x, [report["checkpoints"][k]["kernelRatio"]["p50"] for k in keys],
                     label=label, color=colors[mode], marker="o")
        keys = keys[1:]
        for index, field in ((1, "ackMs"), (2, "checkpointOverrun")):
            axes[index].plot(range(len(keys)), [report["cancellation"][k][field]["p95"] if report["cancellation"][k][field]
                             else None for k in keys], label=label, color=colors[mode], marker="o")
    axes[0].set(title="Cooperative checkpoint cost", ylabel="Kernel p50 / no-check baseline")
    axes[1].set(title="Task acknowledgement", ylabel="p95 latency, ms")
    axes[2].set(title="Work beyond last checkpoint", ylabel="p95 iterations")
    strides = env["strides"]
    for index, ax in enumerate(axes):
        ticks = strides if index == 0 else strides[1:]
        ax.set_xticks(range(len(ticks)), ["Off" if tick == 0 else str(tick) for tick in ticks])
        ax.set_xlabel("Iterations between checks")
        ax.grid(axis="y", alpha=.2)
    axes[0].legend()
    fig.savefig(output / "cancellation.png", dpi=160)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--plot", action="store_true")
    args = parser.parse_args()
    env_bytes = (args.source / "environment.json").read_bytes()
    build_bytes = (args.source / "build.json").read_bytes()
    source = args.source / "trials.ndjson"
    raw = source.read_bytes() if source.exists() else gzip.decompress((args.source / "trials.ndjson.gz").read_bytes())
    env = json.loads(env_bytes)
    require(hashlib.sha256(build_bytes).hexdigest() == env["buildSha256"], "Build manifest hash changed")
    root = Path(__file__).resolve().parent
    for name, digest in env["sourceSha256"].items():
        require(hashlib.sha256((root / name).read_bytes()).hexdigest() == digest, f"Source hash changed: {name}")
    rows = [json.loads(line) for line in raw.splitlines() if line]
    evidence = audit(rows, env)
    summary = summarize(*evidence, env)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "environment.json").write_bytes(env_bytes)
    (args.output / "build.json").write_bytes(build_bytes)
    (args.output / "trials.ndjson.gz").write_bytes(gzip.compress(raw, mtime=0))
    (args.output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    if args.plot:
        plot(summary, env, args.output)
    print(json.dumps(summary["audit"], ensure_ascii=False))


if __name__ == "__main__":
    main()
