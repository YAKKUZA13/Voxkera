# E5-02 isolated geometry spike

Local branch `research/e5-geometry`, based on E5-01 `e8e1946`; no production package
export or Character v1 schema change. This independently implemented geometry
API is research, not an approved new asset dialect.

`tapered-sweep.mjs` defines a piecewise-linear union of balls with linearly varying
radius. It uses an exact quadratic minimum on each segment, with spherical end
caps and inclusive 1e-10 boundary tolerance. This deliberately does not implement
Catmull–Rom interpolation, elliptical/twisted profiles, mesh skinning or cloth.
Integer sample positions match existing v1 voxel centers. Very thin subvoxel
paths can produce empty/disconnected raster geometry; a positive radius is not
a topology/physics guarantee. Empty output is rejected.

`estimateSweep` validates strict private input and checks the conservative AABB
and worst-case segment-test count before voxel enumeration. `voxelizeSweep`
reports estimated and actual work, rejects an occupied-cell overflow and never
returns partial success. Host ceilings: 32 knots, coordinates ±128, radius (0,32],
250,000 candidate centers, 2,000,000 segment tests, 100,000 occupied cells.
Per-input budgets may only tighten those limits.

```text
npm ci
npm run build:pkgs
node --import tsx tests/smoke-tapered-sweep.ts
node research/e5/compare.mjs
node research/e5/render.mjs
npm run ci
```

The test covers caps, straight/elbow/S/crossing paths, taper, contained balls,
400 independent dense sphere-sampling comparisons, deterministic output,
degenerate/nonfinite/oversized input and all three work/output budgets. The
comparison uses all five owned sweep probes from E5-01. Valid v1 baselines retain
the original knots and subdivide their longest gaps into 16/32/64 ellipsoids.
Each uses the real public v1 loader/compiler and existing host ceilings.

`results/comparison-2026-11-04.json` retains raw timing samples and metrics.
Geometry-only source bytes are 103–132 for the private object versus 5,057–6,222
for the 64-ellipsoid shape arrays (full v1 envelope bytes also recorded). Occupancy
IoU against the stated analytic contract is 0.9887–1.0000 for those best baselines.
The shapes look nearly identical at this grid: compact description is the main
demonstrated benefit. The handle case can be slower than v1; this is not a
universal speedup claim. Timings are local Node validate+voxelize medians of 15
samples after three warmups, not renderer/GPU time, model tokens or editor effort.

`render.mjs` builds a private viewer importing public Babylon/voxel APIs. It
renders existing v1 occupancy and prototype occupancy with the same grid/color,
fixed cameras and framing. Ten actual front/three-quarter PNGs, nonblank canvas
gates, renderer metadata and stable resource counts are retained under
`artifacts/ai-native/e5-02/`. Two comparison PNGs and the manifest are committed in
`results/`. Agent inspection confirms visible silhouettes and small occupancy
differences; human likeness approval and general reference-image success remain
not evaluated. Both models are rendered through the raw-voxel adapter; the new
primitive is never smuggled through the v1 recipe compiler.

Outcome: go for versioning/migration RFC and a larger independent study; no merge
into the production schema. The ten balanced analytic references are controlled
probes, not ten fresh user images or the separate 20-reference AI study.

E5-03 adds the isolated `lowerSweepToV1` example and executable lowering tests.
It validates source, bounds expansion to 64 ellipsoids, runs the real v1 compiler
and returns canonical source/recipe hashes, occupied-cell delta and explicit
geometry/editability loss metadata. The caller must retain that report and the
original authoring source; no production CLI/editor performs this conversion.
Full CI/packed consumers passed, followed by the targeted canonical-hash guard.
