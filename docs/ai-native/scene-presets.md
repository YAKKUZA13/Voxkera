# E4-02: Tower-local presets, unchanged reference scene

Implementation commit in Tower: `4255379` (`feat(scene): add E4-02 deterministic
ritual presets`). Authored content stays in the game; no new engine exports,
dependency, JSON dialect or package version was introduced.

`sanctum-presets.ts` separates legacy generator defaults from the reference and
sparse review compositions. Optional typed ruin-ring art controls name count,
radius/width/height base + jitter, two gate angles/clearance and ruin jitter.
New inputs are bounded and reject invalid values; seed/RNG ordering and the
legacy density clamp remain compatible. `ritual-stage-preset.ts` holds local
camera, lighting and image settings. The UI selects named compositions and marks
manual edits as custom. Density step 0.01 now represents the original 0.72 exactly.

Compared with the [E4-01 baseline](scene-parameter-audit.md):

| Check | Result |
| --- | --- |
| Reference scene hash | identical `7d02fd1ba27a327bb773271138aeb52f5a7a458d5ed4241cf431cc0b1580bd7c` |
| Legacy generator-default hash | identical `9217fd82d35e56a53a1b7f8fb4996671971c1bc88ef53c30e2348e53b72c9c83` |
| Scene metrics | identical: 439 nodes, 12,568 estimated triangles |
| Reference / opposite / top PNG hashes | all three byte-identical |
| Sparse -> Reference UI switch | 402 -> 439 nodes, identical restored reference pixels |
| Density control/source | both 0.72 |
| Alternate radius and invalid control inputs | valid changed geometry / explicit rejection |

Evidence: `artifacts/ai-native/e4-02-final/{manifest,comparison}.json`, three PNGs,
and exact source hashes. `scripts/ai-native/audit-scenes.mjs` now also records the
new preset dependencies and checks live preset restoration when that UI exists.
It remains a read-only cross-repository audit, not a production Tower dependency.

Tower validation passed:

```text
npm run build
npm run typecheck
npm run smoke:assets                # includes exact-hash sanctum preset test
npm run smoke:rts                   # all nine regression scripts
npm run smoke:rts:browser
npm --workspace @tower/voxel-lab run build
npm --workspace @tower/voxel-lab run typecheck
npm run smoke:assets:browser
```

Logs: `D:/projeckt/Tower/artifacts/ai-native/e4-02/`. Existing Tower modifications
to main.ts and asset-contract-roadmap.md remain outside the commit. Browser
evidence uses WebGL/SwiftShader; no physical-device/performance claim is implied.
The next stage is E4-03 instance manifest/outliner. E5/E6 remain conditional.
