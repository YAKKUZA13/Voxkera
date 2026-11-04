# E6-01 controlled streaming experiment

This opt-in research viewer uses current public v1 loaders/compiler and shared
Character templates. It is not a game runtime scheduler or a released manifest
API. All three policies receive the same manifest, instance positions and camera
events for a configuration. Source bodies are fetched from an owned localhost
server, checked against declared byte count and SHA-256, then validated/compiled.
All policies reuse per-content templates and deduplicate in-flight loads.

- Eager prepares and instantiates the whole world, with frustum culling enabled.
- Lazy keeps the active 25-instance zone and retains prepared content.
- Predictive adds the explicit next-zone hint during the same dwell interval.
  Teleport carries no hint, so it cannot know an unexpected destination.

The measured matrix has ten repeats per configuration: 50/500/5000 instances,
shared real characters or independent unique marker controls, plus 500-instance
sprint/teleport/oscillation, template-warm cache, localhost and 180 ms latency
stress. There are 36 policy configurations / 360 trials, in seeded shuffled order.
Shared cases use up to eight real repo recipes, including the knight. Unique
cases use one distinct small box-marker recipe per instance; they are a separate
control, not an equivalent set of 5000 independently authored characters.

```text
npm run build:pkgs
node research/e6/run.mjs --smoke --tag e6-smoke-new
node research/e6/run.mjs --tag e6-measure-new
node research/e6/run.mjs --tag e6-measure-new --resume
node research/e6/summarize.mjs e6-measure-new
python research/e6/plot.py e6-measure-new
```

Resume accepts only matching source/build/harness identity and the same recorded
Node/OS/CPU, browser and actual graphics backend. Missing or changed provenance
fails before appending trials or rewriting environment evidence. Each trial is
appended immediately, uses a fresh browser context and closes it. Trial failure
prevents a success marker. Teardown asserts zero owned meshes/nodes/materials;
captured live canvases pass a nonblank gate. Hash, byte-count or source validation
failure prevents instantiation. No browser call-stack interception is used.

Metrics separate fetch, hash, JSON parse, public validation, compiler call,
template CPU/buffer submission and instance creation, plus frame/long-task data,
driver whole-frame samples, observed JS heap and estimated geometry bytes.
Compiler calls include their own public validation. Parallel per-asset timing
sums are not critical-path wall time. Initial asset-ready excludes JS/manifest
delivery and is not FCP. Transition latency includes visible-material readiness
and two frame yields. Warm trials prepare templates outside the timed interval.

Latency is controlled response delay (0/60/180 ms), not bandwidth/loss/4G
simulation. Predictive hints are a controlled upper-bound signal, not learned
future gameplay. Driver GPU counters on SwiftShader are sampled last-known
whole-frame values and can repeat; upload-only GPU timing is unavailable.
Chrome heap samples and geometry-buffer estimates are not exclusive driver
allocations or exhaustive peaks. Physical-device/performance acceptance and the
full matrix in SPEC-13 are separate gates. Report these limits with every graph.

## Subsequent local tooling

- E6-02: [content manifest and compiled cache](../../docs/ai-native/content-cache.md).
- E6-03: [resource ownership and cancellation](../../docs/ai-native/resource-ownership.md).
- E6-04: [lossless compressed delivery](../../docs/ai-native/source-compression.md).

These helpers are independently tested experiments, outside engine exports.
They do not retroactively change the measured E6-01 harness or its results.
