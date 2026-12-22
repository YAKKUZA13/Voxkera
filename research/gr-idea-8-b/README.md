# GR-IDEA-8 вЂ” GPU expansion of greedy rectangles

Research only, revision `b486ed13b0d0f4cce38aa8b1f02b9b0459469343`. No engine changes or solver.

## Reproduce

From that repository root with its locked dependencies installed, Node 24+, Linux
container named gr8-b mounted at /work, Windows host with Node, Edge and Playwright.
PowerShell commands for the pilot (choose a fresh raw filename on repeats).

```powershell
docker exec gr8-b node research/gr-idea-8/build.mjs
docker cp gr8-b:/tmp/bundle.json "$env:TEMP/gr8-b-bundle.json"
$env:NODE_PATH=(Resolve-Path ../../stage-i/game/node_modules).Path
node research/gr-idea-8/run.cjs "$env:TEMP/gr8-b-bundle.json" "$env:TEMP/gr8-b-3.json" 3
node research/gr-idea-8/analyze.cjs "$env:TEMP/gr8-b-3.json"
```

Outside this workspace set NODE_PATH to the host node_modules containing Playwright.
The temporary bundle contains the exact `modelFixtures(bytes,16)` texts from
`scripts/benchmark-models.mjs`, the source hash and bundled code. The build exposes
the private rectangle visitor only in memory. The runner intercepts localhost in
Playwright and needs no server. It requests a high performance NVIDIA adapter with
timestamp queries and uses developer flags only in that isolated headless session.
The JSON records the flags, adapter, hashes, browser, ordered observations, errors,
warmup, checks and raw pass timestamps in ns.

## What changes

All runs begin with the same trusted D key and recompile all 16 unique knight
variants via readChatRecipe. No reuse across models. There are three controls.

* **Babylon** runs the current synchronous createCharacterAssetTemplate, instantiates
  and positions the 16 actors as in the character benchmark, waits for readiness,
  renders with a hemispheric light in WebGL2 and reads one pixel to force completion.
  All meshes must be active. This is a separate reference, 20 runs after each block.
  bufferData calls with typed array data for vertex/index targets are counted.
  Geometry size comes from template footprints. Render-only timer queries are
  optional and disjoint or unavailable results are omitted. The one-pixel fence
  contributes a further 4 bytes, no geometry readback in timed samples.
* **CPU** isolates current geometry generation via computeGreedyGeometry(false)
  and partitionVoxelMaterials with the same triangle reversal as applyGreedyGeometry.
  It writes three float streams and one uint16 index stream per part into batch
  buffers in WebGPU. This is the matched baseline for the GPU comparison.
* **GPU** uses the same CPU occupancy, sweep, merge, AO and tint semantics.
  CPU sets the stable material order, diagonal and exact RGB values to preserve
  double precision rounding. It sends one 21-float record per quad (signed axis,
  layer, u, v, h, w, diagonal, local ordinal, destination ordinal, four RGB).
  A compute invocation generates four positions, normals, RGBA and six packed
  indices. One workgroup handles 64 quads. This path assumes <=16384 quads
  per part and <2^24 overall. A larger workload needs explicit chunking and bounds.

The two WebGPU paths have identical output layouts, index ranges, part draws,
1024-square offscreen color/depth targets and shaders. Rest geometry is projected
directly into tiles with simple lighting. They omit Babylon rig creation, surface
materials, UI and presentation. Differences from Babylon therefore cannot establish
a production speedup. The paired comparison includes batching the packet upload,
so cannot separate call reduction from compute expansion.

## Correctness, timing and ownership

Before warmup and after each block, read back every byte of the actual four
Babylon WebGL buffers per part, compare against CPU WebGPU, then compare CPU
with GPU WebGPU byte for byte including normals, colors and index order. Check
names, model association and material ranges. Verify all 16 Babylon geometry
fingerprints against the pinned knight hash and require distinct palette hashes.
Log a SHA-256 of combined WebGPU output. These checks are outside timings.

The batch owns every temporary buffer. STORAGE writes and VERTEX/INDEX reads
use the same buffers in successive passes of a single encoder. No geometry
copy or CPU wait between passes. Each batch waits for queue completion before
destroying resources in finally. Validation, internal and allocation scopes,
uncaptured errors, device loss and page errors invalidate results. The remaining
counter tracks the ownership list after destroy calls, not driver reclamation.
Only one batch is in flight. Forced loss, cancellation and overlapping updates
are untested. The next batch is never authorized to reuse the previous outputs.

Latency is event.timeStamp to queue completion (WebGL uses the pixel fence),
including event queue delay, compile, mesh, submission and GPU execution.
It excludes hardware input, compositor and display delay. GPU time spans first
pass start to draw pass end, including any intervening gap and excluding queue
uploads. After the latency endpoint a separate query resolve and 32-byte
copy/map read timestamps once per sample. Counts and bytes refer to explicit
geometry uploads at the graphics API, excluding JS construction, internal
driver copies and instrumentation. liveBytes sums simultaneously allocated
geometry buffers including the packet. Excludes render targets (8 MiB logical
for WebGPU), timestamp buffers (64 bytes), driver allocations and host memory.
Heap observations are Chromium usedJSHeapSize snapshots, subject to GC.

Four warmup pairs precede three blocks of 40 pairs, alternating order and
reversing the start order each block. p95 uses nearest rank. Intervals use
3,000 seeded resamples of pairs with replacement within each block.
All blocks share one process and serial dependence can invalidate the nominal
95% coverage. Require consistent gains beyond noise and correct full work
before attributing any improvement.

## Pilot result, 2026-12-22

**Keep the prototype isolated.** The transfer reduction is real. A latency
improvement in the complete renderer remains open. Two of three paired block
intervals include zero and the apparent advantage shrinks with run order.

Windows, RTX 5070 Ti Laptop GPU (Blackwell 0x2f58), driver 32.0.15.9191,
headless Edge 159.0.4402.78, Playwright 1.56.1, host Node 26.13.0,
Linux build Node 24.24.0. Source SHA-256
`57b417c680d1bbdc78ecc8da933cd93a618d250008fdceb6f10477fc79e3be9e`.
Raw evidence stored separately in `artifacts/gr8-evidence/raw.json`, SHA-256
`9ff65a5b2c0de47d98d5c3a666e9ee13625769084365d3bfedf873c9ff10c454`.

| Path | n | p50 / p95 input ms | Median GPU ms | Writes | Upload bytes | Live geometry bytes |
|---|---:|---:|---:|---:|---:|---:|
| Current Babylon reference | 60 | 509 / 571.7 | 7.921 render | 1152 | 13036224 | 13036224 |
| Matched CPU | 120 | 291.1 / 341.5 | 0.05485 | 1152 | 13036224 | 13036224 |
| GPU expansion | 120 | 280.2 / 323.6 | 0.16829 | 1 | 6366528 | 19402752 |

| Block | CPU p95 ms | GPU p95 ms | Paired p95 difference interval ms, GPU minus CPU |
|---|---:|---:|---:|
| 1 | 348.6 | 298.1 | −70.1 to −18.3 |
| 2 | 337.6 | 318.9 | −35.6 to +17.4 |
| 3 | 332.1 | 324.4 | −33.1 to +1.5 |
| Pooled | 341.5 | 323.6 | −33.1 to −10.8 |

Each WebGPU batch drew 75,792 quads across 288 parts and 960 material ranges.
Four full comparisons passed, combined geometry SHA-256
`8689da4a0cb20284ebeb0082b5a9860d9385f9e0dd54340b0cc010370a0aa739`.
No captured GPU errors. The initial smoke test stopped before timing because
the two layout objects serialized keys in different orders. Aligning field
order fixed the comparison without relaxing geometry checks.

Upload bytes fell 51.2% while peak live geometry buffers grew 48.8%.
Both paths already avoid geometry readback. Median compute cost 0.112 ms.
Median CPU meshing changed from 226.1 to 214.8 ms, encoding from 5.4 to
3.1 ms, and completion wait including finish and submit from 3.7 to 6.0 ms.
The main observed change is CPU work. No causal claim about synchronization
alone is warranted. Next isolate one packed CPU upload with identical material
rendering, then repeat across independent browser sessions and devices.

