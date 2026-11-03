# Test strategy, golden assets, agent-quality experiment

## Layers / Test pyramid

### T0. Schema / unit

Every fixture under current `characterRecipeSchema`, `validateCharacterRecipe`. Invalid cases: duplicate IDs, missing parent, graph cycle, palette id missing, key time unsorted, budget violation, unknown strict field, invalid `formatVersion`, coordinates outside [-256,256], sparse AABB cost, too many keys. Check exact code/path. Baseline `warden.json` MUST remain passing.

### T1. Compiler

`compileCharacterAsset` on all supported fixtures, actual voxels <= budgets, deterministic bounds, no empty geometry, all part IDs unique and all sockets mapped. Snapshot topology digest/voxels/bounds (avoid snapshot of entire giant mesh). Transform regression for parent order, inclusive box, YXZ rotations and rest-relative translation.

### T2. Babylon runtime

Create template → instantiate x N → sample clip → attach child → detach child → dispose instances/template. Expect no leaked meshes/materials owned by asset, no socket drift, no shared mutability across instances. Do not assume memory count exactly zero if engine uses global caches; establish baseline.

### T3. Browser screenshot smoke

Actual `examples/character`, Playwright screenshot stable front/side/back/three-quarter. Confirm ready hook, 512x512 screenshot, non-blank model silhouette, clips pose matrix, downloadable recipe. Font/OS/GPU pin and tolerance; differences reviewed manually before `snapshot update`.

### T4. Studio e2e

Import fixture → select part → modify pivot → undo/redo → save → reload → compare canonicalized recipe + screenshots. Malformed JSON must show non-destructive error. Strict schema prevents editor-only fields export.

### T5. Agent chat skill benchmark

20 image refs with usage rights, minimum 5 simple stylized humanoids, 5 creatures, 5 articulated props, 5 negative/out-of-scope. Consistent model version/prompt budget and no tool use in chat-only test. A/B: generic assistant vs same assistant with Skill. Randomize orders/seed, repeat ≥3 prompts per case when possible. Controls: same input and output limit. Blind manual review + objective stages.

Metrics: top-level format valid, semantic valid, compiler success, first-pass pass, number of corrected instructions, median tokens, time to game-ready, visual criterion scores and consistency. For out-of-scope: correct refusal/limitation is success (not forced fake geometry).

### T6. Performance

Representative world: same compile path, warm/cold cache, 1/10/100/1000 instances, desktop/mobile; measure geometry compile ms, main thread blocking, max memory, draw calls, frame p50/p95/p99. For streaming separate eager/lazy/predictive. No claim if GPU unavailable.

## Test artifacts layout

```text
tests/ai-native/
  fixtures/
    positive/
    negative/
  expected/
    schema-validation.json
    compile-stats.json
  visual/
    review-profile.json
    screenshots/<asset>/<hash>/<view>.png
  reports/
    benchmark-YYYY-MM-DD.json
```

Source images: use licensed/created examples, don't assume reference from Pinterest can be redistributed.

## Acceptance gates per milestone

| Milestone | Minimum evidence |
|---|---|
| Audit | baseline commit, npm ci, npm run ci logs, inventory, known failures |
| P0 skill | 3 recipes from references, validation+compile via real packages, visual screenshots/manual review |
| CLI | documented stdout/exit code, 10 negative cases, packed package smoke |
| Visual harness | 4 camera views and fixed renderer manifest, screenshot diff regression |
| Studio | round trip, history, source mapping, 3 regression assets |
| Scenes | seeded deterministic output + one Tower scene no regression |
| Streaming | actual A/B numbers from representative worlds |

## Quality report template

| Attribute | Status | Evidence |
|---|---|---|
| structural schema | pass/fail/notRun | validator output |
| semantic graph | pass/fail/notRun | validator output |
| compiled geometry | pass/fail/notRun | compiler output |
| correct silhouette | pass/fail/uncertain/notReviewed | side-by-side png |
| required details | pass/fail/uncertain/notReviewed | checklist |
| rig pose integrity | pass/fail/notReviewed | animation montage |
| production performance | measured/notMeasured | browser benchmark traces |

No score if not evaluated. Mark sourced image side(s) and inferred side(s).
