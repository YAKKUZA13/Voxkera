# E4-01: Tower ritual scene baseline and parameter inventory

Audited after the E3 Studio critical path. This step is read-only in Tower;
no authored scene, gameplay, compiler, public API or JSON dialect was changed.

## Reproducible evidence

```powershell
node scripts/ai-native/audit-scenes.mjs D:/projeckt/Tower e4-01-baseline-verified
```

Choose a new final argument on rerun: the audit refuses to overwrite evidence.
It generates the actual Tower scene with its installed public `@voxkera/engine-scene`
API, validates it, compares repeated same-seed output, confirms another seed
changes output, then serves the existing voxel-lab on an owned ephemeral localhost
port. Three real canvas PNGs exclude the control panel. Console/runtime/HTTP
errors fail the audit; a success manifest is written only after all captures pass
the nonblank gate and relevant source hashes are unchanged. Browser/server close
after the run. No Tower source copy enters a Voxkera library package.

Baseline: Tower `df56e2cf34a50e6b51f44e803eac67fab7fbfbb0`, with pre-existing
modifications in `docs/sciens/asset-contract-roadmap.md` and
`packages/voxel-lab/src/main.ts`. The latter changes a shared light direction;
the ritual host disables those shared lights, but its exact modified source hash
is still recorded. Baseline evidence describes this working tree, not clean HEAD.

Environment: Windows 10.0.19045, Node v24.13.0, Chromium 156.0.8078.80,
WebGL2 / ANGLE SwiftShader; viewport 1600×900, DPR 1, canvas 1220×900,
existing 540p nearest-upscale ritual stage, fixed effect time 0.

| Actual scene property | Baseline |
| --- | --- |
| Host parameters | seed 1337, particleCount 120, density 0.72, implicit scale 1 |
| Serialized scene SHA-256 | `7d02fd1ba27a327bb773271138aeb52f5a7a458d5ed4241cf431cc0b1580bd7c` |
| Nodes / render nodes | 439 / 422 |
| Estimated triangles | 12,568 |
| Colliders / sockets | 40 / 13 |
| Emitters / animated instances | 5 / 209 |
| Validation | passed; same-seed equality passed |
| Views | reference / opposite / top, all nonblank |

Full scene, exact source/lockfile hashes, image hashes, host controls and renderer
diagnostics: `artifacts/ai-native/e4-01-baseline-verified/`. Early attempts remain
separate failed artifacts; the `verified` directory is the successful baseline.
The manifest contains local host timing samples, which are not a controlled FPS
comparison, real-device measurement or proof of GPU performance. Human visual
fidelity and gameplay/navigation acceptance remain separate checks.

![Actual ritual reference view before parameterization](../media/ai-native/e4-ritual-baseline.png)

## Classification for E4-02

| Location | Category | Values / rule | Next treatment |
| --- | --- | --- | --- |
| `ritual-lab.ts` image processing | Render defaults | ACES, exposure 0.94, contrast 1.12, ambient RGB | Local named review-stage preset; preserve values |
| `ritual-lab.ts` stage and views | Render defaults | height 8.9, top 11.5, pixelHeight 540; key/fill/glow/shadow budget; target [0,1.82,0] | Keep in Tower until a second consumer proves reuse |
| `ritual-lab.ts` controls | Artist inputs | seed 1337, particles 120, density 0.72, animate false | Typed named initial preset; deterministic rebuild on explicit change |
| `procedural-sanctum.ts` layout | Artist parameters | walls: count round(6+density×8), radius 5.15+random×0.65; width 0.75+random×0.85, height 0.65+random×1.45 | Named bounded layout/shape ranges; preserve operation and RNG order |
| `procedural-sanctum.ts` gates | Layout + invariant | diagonal gate angles π/4 and 5π/4; angular clearance 0.3; skip rule | Values may be named layout policy; preserving open gates is an invariant |
| `procedural-sanctum.ts` rubble/paving | Artist parameters | counts 8+density×14 and 18+density×14; radial ranges, sizes, jitter, material thresholds | Named authored preset parameters; leave low-level sampling arithmetic local |
| `procedural-sanctum.ts` grid | Artist parameters + invariant | 1.16/1.02 spacing, dais exclusion 4.05, occupancy and jitter; nonblocking paving | Name meaningful knobs; preserve nonblocking district-floor policy |
| `ritual-sanctum.ts`, `ritual-caster.ts` | Authored content | masonry, caster body/cloak, rune composition, material palette, emitter art | Stay in game fixtures; no mechanical move to engine |
| All generators | Algorithm invariants | seeded RNG call order, angular wrap via atan2(sinΔ,cosΔ), hierarchy, fragment ID scoping, socket/collider ownership | Preserve, test; do not expose every arithmetic constant as a UI parameter |
| Scene budgets | Limits | maxNodes 480, maxEstimatedTriangles 24,000; emitter/instance caps | Explicit validation gates, not silent content truncation |

## Actual contracts and discrepancies

1. The ritual is already `SceneKitSpec` with `formatVersion: 1`, materials, mesh
   primitives, emitters, colliders and sockets, rendered by `buildSceneKit`.
   This is a different existing contract from Character v1 and Building v3.
   Building v3 can compose voxel buildings, but it does not replace the complete
   ritual host/effects contract. E4 must reuse these actual public APIs rather
   than invent a second scene dialect or silently convert effects into Building.
2. The generator default seed is `0x51a7c7` (5,351,367), whereas the demo host
   explicitly uses 1337. Keep two named presets/contexts; do not replace one
   with the other. The audit records both generated hashes.
3. Density is currently clamped in the generator. A new validated configuration
   boundary must be explicit and preserve legacy default callers; rejecting
   invalid new preset input must not silently redefine the existing contract.
4. The density input declares value 0.72, min 0.35, step 0.05. Chromium exposes
   its initial value as **0.70**, while the closure generates **0.72**. E4-02
   should make the existing value representable (e.g. step 0.01), retain generated
   density 0.72 and prove identical default geometry/captures.
5. IDs based on accepted array order, especially crypt-paver `gridIndex`, remain
   deterministic at a fixed seed/config but may renumber after parameter changes.
   Stable editable instance identity is an E4-03 manifest/outliner concern;
   do not pretend an array index is a durable prefab identity.

## Next commit boundary

E4-02 belongs in Tower's local fixtures/host: named typed default presets and
meaningful artist ranges; no content promotion into Voxkera core without a second
consumer. Preserve seed, RNG calls and default serialized scene hash, then compare
reference/opposite/top PNGs and metrics with this baseline. Run Tower's artifact
boundary check, build/typecheck and RTS regressions before committing that change.
Keep the two pre-existing Tower edits outside the implementation commit.
E4-02 is now implemented and verified in Tower; see [preset results](scene-presets.md).
E4-03 scene instance manifest/outliner and conditional E5/E6 remain open.
