# E4-03: scene instance manifest and Outliner

Implementation extends Tower's existing ritual demo; the engine's public formats
and six published package versions are unchanged. E4-03 adds a Tower-local
manifest with one allowlisted procedural generator, reference-based instances,
scoped hierarchy selection and source-backed placement. It adapts the existing
`SceneKitSpec` / public `buildSceneKit` path rather than inventing a replacement
engine scene schema.

## Implemented scope

- Explicit asset IDs and instance IDs, one parameter definition per asset.
- Outliner hierarchy/search and real mesh picking scoped by instance + node ID.
- Position, XYZ rotation and scale, asset reassignment, optional 0.25-unit snap.
- Duplicate/remove instances without renumbering existing identities.
- Source history, validation-before-install, canonical manifest download/import.
- Camera framing, last-good-preview preservation and staged resource cleanup.
- Two genuine local manifest examples and automated unit/browser regressions.

Start Tower with `npm run dev:lab`, choose Ritual and use Scene outliner. Duplicate
instance produces a second rendered composition using the same asset entry.
The one-instance original and two-instance pair are also editable JSON files in
`Tower/packages/voxel-lab/public/scenes/`. Changing an asset's art parameters
updates all references; changing placement updates only its selected instance.
Import/export keeps source; animation/camera/selection/filter state stays preview-only.

The local manifest uses `manifestVersion: 1, kind: "tower-ritual-scene"`. It is not
loadable by the public Character/Building validators and is not the proposed E6
streaming manifest. No arbitrary modules, source code, filesystem paths or URLs
can be selected from its JSON. Host limits: 256,000 UTF-8 bytes, eight asset
entries, four placed instances, 1,920 aggregate nodes and 96,000 estimated
triangles. Invalid generated scenes still fail the existing public validator.
Detailed fields/limits and commands are documented in Tower's
`docs/sciens/scene-outliner.md`.

Generated child node IDs are scoped inspection targets, not durable editable
identity through changed procedural configurations. Legacy crypt-paver indices
can change; the manifest's authored instance IDs persist through file round-trip,
array reordering and deletion. Direct generated-node edits, geometry brushes,
network loading, predictive streaming and cross-instance GPU geometry caches
remain outside this step. No algorithms move into the engine without reuse in a
second actual consumer (E4-04 condition).

## Evidence

Implementation commit: Tower `d1241b8` (`feat(scene): implement E4-03 manifest
instances and outliner`). Source and capture baseline:
`artifacts/ai-native/e4-03-before/` at Tower commit `4255379`, with its two
pre-existing working-tree edits recorded. The final committed-source audit is in
`artifacts/ai-native/e4-03-committed/{manifest,comparison}.json` and three PNGs.
It records Tower HEAD `d1241b8`, exact relevant source/lockfile hashes and renderer.

| Regression | Result |
| --- | --- |
| Original scene hash | identical `7d02fd1ba27a327bb773271138aeb52f5a7a458d5ed4241cf431cc0b1580bd7c` |
| Generated nodes / estimated triangles | identical 439 / 12,568 |
| Reference / opposite / top PNGs | all three byte-identical to pre-E4-03 baseline |
| Two actual instances, one asset definition | 878 generated nodes; independent transforms and scoped selection |
| File round-trip and history | ten actual export/import cycles, undo/redo and failed-install isolation pass |
| Dispose/recreate | three browser remounts restore 472 meshes / 440 transform nodes / 36 materials and 25 shadow casters |
| Runtime resources | repeated NullEngine replacement and injected second-handle failure release owned resources; one scene-owned BRDF texture remains until scene disposal |

The production browser test also covers asset reassignment, nonuniform scale,
snapped positions, stable IDs through source reordering/removal, preview-only
animation, a held file read followed by newer form input, distant-instance
framing, camera-limit restoration and keyboard disclosure focus. The full valid
four-instance source capacity and invalid five-instance input are tested. The
particle control now represents every valid integer count, and seed input bounds
match the supported unsigned 32-bit range.

Passed commands and local logs:

```text
Voxkera: npm run ci                     artifacts/ai-native/e4-03/ci.log
Voxkera: npm run smoke:browser          artifacts/ai-native/e4-03/browser.log
Tower:   npm run build                  artifacts/ai-native/e4-03/build.log
Tower:   npm run typecheck              artifacts/ai-native/e4-03/typecheck.log
Tower:   npm run smoke:assets           artifacts/ai-native/e4-03/smoke-assets.log
Tower:   npm run smoke:rts              artifacts/ai-native/e4-03/smoke-rts.log
Tower:   npm run smoke:rts:browser      artifacts/ai-native/e4-03/smoke-rts-browser.log
Tower:   npm run smoke:assets:browser   artifacts/ai-native/e4-03/smoke-assets-browser.log
```

Voxkera CI includes isolated npm tarball consumers and public API snapshots. Tower
checks keep the six installed registry package artifacts and all nine RTS scripts.
The assets browser command builds the production voxel-lab bundle before the new
Outliner checks. Chromium 156 / WebGL2 / SwiftShader results are desktop software
rendering evidence; the mobile-size test checks horizontal overflow, not physical
device support. No FPS/streaming improvement or artistic approval is claimed.
Pre-existing Tower main.ts/roadmap edits and Voxkera publishing.md remain outside
these implementation commits.

![Production Outliner: two instances referencing one asset](../media/ai-native/e4-scene-outliner.png)
