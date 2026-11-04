# E5-04: voxel editing layer gate

Decision on 2026-11-04: **do not add a voxel patch dialect at this checkpoint**.
The explicit user edit in the current evidence is +20% shoulders, successfully
represented by existing box/ellipsoid source commands, validation and re-render.
No voxel-brush authoring session, per-cell correction demand or brush-vs-parametric
productivity comparison is recorded. Embroidery/cloth limitations are not proof
that an arbitrary paint layer solves the required problem.

`node scripts/ai-native/audit-edit-cost.mjs` measures current source validation and
voxel compilation, without changing recipes. Three warmups and 15 local Node
samples per E1 asset produced these observed medians on this checkout:

| Asset | Validate + voxelize median ms |
| --- | ---: |
| moss-courier | 2.89 |
| reef-ray | 1.58 |
| signal-lantern | 1.73 |
| black-gold-knight | 8.23 |

Raw samples, exact recipe hashes and work/voxel counts are retained in
`evidence/e5-04-compile-cost.json` and ignored artifacts under
`artifacts/ai-native/e5-04/`. This excludes meshing, GPU submission, browser
rebuild/interaction, brush frequency and physical devices. It is not evidence
that a 60 Hz full rebuild is cheap, or that per-cell edits would be faster.

Reopen when an actual correction task needs add/remove/recolor beyond practical
primitive edits. Measure part/chunk recompilation and undo/source size first.
An approved patch source would need its own versioned container, explicit ordered
add/remove/recolor semantics, part/material ownership, budget/coordinate ceilings,
hash-guarded rebasing and loss-aware conversion. Preserve the parametric source;
do not silently expand thousands of one-cell boxes or put paint fields into v1.
This gate does not block E6's independent streaming experiment.
