# SPEC-08/20: bounded multi-pass asset review

Implemented after the full [coverage audit](spec-coverage-audit.md). This closes
the first engineering item in that audit, not the full authoring specification.
The existing `render` command and `neutral-v1` editor route retain their behavior.
No package exports or Character v1 / Building v3 schemas change.

## Run

```text
npm run build
npm run --silent asset -- review skills/voxkera-assets/assets/black-gold-knight.json --out artifacts/ai-native/knight-review --json
```

`review` accepts one local validated Character v1 file and an explicit output
directory. It emits one JSON report, with the existing input/compile/render/
unsupported exit conventions. Its fixed review matrix cannot be combined with
`--views`, `--clip`, `--time` or `--force`; use `render` for a custom single pose.
It never overwrites an existing evidence directory.

## Captures and material semantics

Each report has `22 + 5 * clipCount` actual Babylon PNG captures:

- Five rest views (front, side, back, three-quarter and game) for each of three
  passes, at 512×512 native render resolution.
- Game views at actual **64×64 and 128×128 render buffers**, for all three passes.
  These are not downsampled large screenshots. The contact sheet enlarges them
  with nearest-neighbor display for inspection; original files retain their sizes.
- Rest plus 0/25/50/75/100% of **every** clip, neutral three-quarter view, with
  magenta dummy attachments at all declared sockets. Assets without clips or
  sockets remain supported. Quarter samples do not promise continuous-time
  collision/visual correctness between samples.

`neutral` uses the public template's vertex colors/AO and authored surfaces under
fixed white key/fill lighting. `silhouette` uses solid black on white, ignoring
palette, emission, face tint, vertex AO and lighting. `albedo` maps actual palette
RGB to unlit materials by the public mesh submaterial slots. Vertex colors are
disabled because the mesher bakes face tint/AO into them. Authored emission and
specular response are excluded; source palette/material values are preserved.
This opaque palette pass is not a texture/PBR material reconstruction.

All views are orthographic. The named game preset is an RTS inspection camera:
alpha π/4, beta 0.65 radians. It is not claimed to reproduce every game's camera.
The model occupies a padded region of the square frame; 64/128 describe the image
resolution, not an exact character silhouette height.

The three rest passes share framing. Motion uses one scale derived from the
largest sampled pose diagonal (including attachments), with 1.2 padding. The
camera follows each pose's center so large root translations stay visible.
Actual per-pose world bounds, camera targets and aggregate world-union bounds are
recorded; this camera-following montage must not be read as proof of zero root
motion. No automatic rescaling hides part expansion from one sampled pose to
another. The same renderer, DPR=1 and shader bundle apply across passes.

## Proof and output

Output: `<out>/<exact-source-SHA256>/<profile-SHA256>/` containing source JSON,
each PNG, `summary.json`, a self-contained `contact-sheet.html` and a PNG of that
contact sheet. Captions are escaped data. No reference image is fetched or bundled.
The profile identifies actual Node/compiler/browser/renderer, camera/material/framing policy,
capture plan, harness hash and built browser bundle hash. Every capture has its own SHA-256,
dimensions, nonblank statistics, pose and transform/attachment evidence.

The runner checks finite rig transforms, dummy/socket anchor errors <1e-6,
  actual canvas **and WebGL drawing-buffer** dimensions, hash consistency, clean console and exact same-frame
pixels on returning to rest. Looping end time wraps to start according to the
existing sampler; one-shot end samples the final pose. Seeking uses public
`sampleClip` and never advances the gameplay event loop. Cleanup checks zero
owned meshes, transform nodes and materials. The capture host is available only
on the explicit `?capture-review=1` route; ordinary Studio has no capture API.

Work is bounded: 32 clips, at most 182 planned shots under a 192-shot ceiling,
64 million planned capture pixels, 64 MB total written evidence and a 180-second
capture deadline, plus finite browser operation timeouts. Source is capped at
1 MB UTF-8 before the public validator/compiler. Broken input never starts a
capture job. Small-buffer nonblank thresholds scale with image area; the legacy
render gate retains its previous default threshold.

`rendered: true` means captures succeeded. `visualStatus` and `humanApproval`
remain `notEvaluated`. It does not certify resemblance, readable details, absence
of intersections, plausible motion, physical-device performance or game readiness.
Persistent review/project state and actual human decisions are the next separate
implementation step.

## Validation

- `tests/smoke-review-plan.ts`: maximum plan/work limits, all-clip quarter sampling,
  loop/one-shot policy, real game buffer sizes and safe deterministic filenames.
- `tests/smoke-capture-review.ts`: strict loading, competing hashes, replacement
  without resource growth, bounded poses, all-socket alignment and disposal during
  hashing using public Babylon APIs under NullEngine.
- `scripts/smoke-asset-review.mjs`: real PNG palette/silhouette pixel checks,
  emission exclusion, two-clip matrix including a 100-grid-unit translation,
  matching hashes across repeated runs, exact rest reset, static/no-socket fallback,
  invalid input, no-overwrite and missing-browser behavior.
- Existing `smoke-asset-render.mjs` still verifies deterministic four-view render,
  same-ID import readiness and translated pose fitting.
- New browser review smoke joins `npm run smoke:browser`; the ordinary browser
  smoke verifies that the new capture API is absent from the default route.

Local full verification logs: `artifacts/ai-native/review-v1/{ci-final,browser-final}.log`.
The standard CI includes isolated tarball consumers and public API snapshots.

## Knight evidence

The unchanged E1 knight source (`57b417c6…`) produced 27 successful captures:
15 views, 6 game-size images and 6 rest/clip poses. The committed
[proof manifest](evidence/render-review-knight.json) records exact source/profile/
harness/bundle/image hashes, actual drawing buffers and zero owned resources
after cleanup. The final browser runner also passed again with the final
harness metadata (`artifacts/ai-native/review-v1/review-final.log`).

![Knight: three passes, game sizes and sampled motion](../media/ai-native/review-knight-passes.png)
