# Worker JS heap grows with high-cardinality shared strings despite stable shared heap

## Environment

- `@arv/threads@0.2.0`, upstream revision `ae84d84ac729d1cd6eaf7ec3f0e61d8408403f4b`
- Edge 158 on Windows x64, with a matching retaining path in Chromium on Linux
- One worker, one `SharedArray(String, 1)`, and fixed-width ASCII strings

## Reproduction

Save `repro.mjs` in an empty directory and run the following with Node.js 26.

```sh
npm install @arv/threads@0.2.0
node repro.mjs
```

Open the printed loopback URL and let the 300 batches finish. The worker assigns a new 80-character string to the same slot, checks the value, then clears the slot before the next iteration. Open the 30-second inspection window and take a heap snapshot of the `threads-worker.js` target. Run a fresh page with `?repeat=1` for the one-value control. The fixture uses the published runtime and browser pool. The inspection button submits an async task to let the same worker service the profiler.

The shorter `?rounds=20` run completed with one live shared allocation and zero pending releases. After forced GC, all **10,240** input strings still appeared as keys in the worker's `strAddr`. The repeated-value control retained **one** key at the same batch count. The instrumented 60-second run reached **153,600** keys and **21.62 MiB** of retained size for that map. These measurements use the same one-slot workload. [Standalone repro](repro.mjs) · [Worker snapshot evidence](results/standalone.json) · [Full experiment](README.md)

## Retaining path and expected behavior

The V8 graph shows a strong path from the worker module context to the string keys.

```text
worker GC roots → runtime module context → strAddr (Map)
  → Map backing table → individual string key
```

In `remember`, reaching 16,384 entries in `addrStr` clears both maps. The shared allocator recycles addresses in this workload, so `addrStr` stays small while the distinct strings in `strAddr` accumulate. The short worker snapshot after clearing the application slot still shows those strings reachable after GC. I expected the local string-to-address cache to stay bounded under address reuse. [Pinned runtime](https://github.com/arv/threads/blob/ae84d84ac729d1cd6eaf7ec3f0e61d8408403f4b/src/runtime/runtime.ts)

A diagnostic build that also checks `strAddr.size` kept **5,645** input strings after the same 153,600 writes, at its final position in the eviction cycle. The test only changes the local cache limit and preserves the values read back from the slot. The reproducible claim concerns reachable entries held by this map. Process memory also includes other allocations and can remain elevated after GC.
