# E5-02: bounded tapered-sweep experiment

Implementation is isolated on local branch `research/e5-geometry`, commit
`c7268f8`, worktree `D:/projeckt/Voxkera-e5-spike`, based on E5-01 `e8e1946`.
Production Character v1, Building v3 and package exports remain unchanged.
Read the prototype with `git show research/e5-geometry:research/e5/README.md`.

The prototype voxelizes the union of balls with linearly varying radius along
a piecewise-linear path, including spherical caps. It computes the exact minimum
of a quadratic on each segment rather than adding an unbounded sampling loop.
Integer centers match existing voxels, with documented 1e-10 boundary tolerance.
Curved interpolation, elliptical profiles, twist, cloth and deformation are not
implemented. A positive subvoxel radius does not guarantee connected raster
geometry; empty output fails.

Pre-allocation limits cover 32 knots, coordinates ±128, radius (0,32], 250,000
candidate centers, 2,000,000 worst-case segment tests and 100,000 occupied cells.
Input budgets may only tighten them; output overflow returns no partial success.
Tests include rods/caps/taper, elbows, S paths, crossings, contained balls,
nonfinite/degenerate input, sparse-AABB rejection and 400 independent dense
sphere-sampling comparisons away from the boundary.

## Measured comparison

Five owned sweep probes were compared against actual valid v1 recipes with
original knots plus longest-gap subdivisions into 16/32/64 ellipsoids. All use
the exported v1 loader/compiler and current host ceilings. The retained raw
results are in [e5-02-comparison.json](evidence/e5-02-comparison.json).

| Probe | Prototype geometry bytes | v1 64-shape bytes | v1 occupancy IoU against analytic contract |
| --- | ---: | ---: | ---: |
| horn | 103 | 5,929 | 0.9940 |
| tail | 118 | 6,065 | 1.0000 |
| branch | 107 | 6,040 | 0.9909 |
| handle | 132 | 5,057 | 0.9887 |
| hair-lock | 119 | 6,222 | 0.9958 |

Byte columns compare geometry descriptions; full v1 envelope sizes are also
recorded. IoU measures the declared mathematical probe, not human likeness or
unseen geometry inferred from a photograph. At this resolution the best v1
baselines look nearly identical: compact editable description is the demonstrated
gain. Local timings retain 15 samples after three warmups for validate+voxelize;
they are not model-token counts, editor adjustment time or GPU measurements.
The handle can cost more than v1, so this is not a universal performance claim.

The private production Vite viewer uses public raw-voxel Babylon APIs for both
occupancies, with fixed camera/grid/color/framing. Ten actual front/three-quarter
PNGs, per-canvas nonblank gates, renderer metadata and stable replacement resource
counts passed. Agent inspection confirms the visible contours and small raster
differences; human review is not evaluated. The proposed shape never passes
through the v1 compiler. Full CI and isolated packed consumers passed in the
worktree (`artifacts/ai-native/e5-02/{ci,render}.log`).

![Front comparison of the controlled handle](../media/ai-native/e5-handle-comparison.png)

![Three-quarter comparison of the controlled horn](../media/ai-native/e5-sweep-comparison.png)

## Decision

Proceed to the opt-in dialect/migration RFC. Keep the implementation isolated:
five balanced technical sweep cases do not replace the independent reference/AI
study, and a private voxelizer is not yet an approved public authoring contract.
Extruded profile remains the second ranked candidate, not an implemented primitive.
