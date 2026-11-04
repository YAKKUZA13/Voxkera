# E4-04: engine promotion gate

Reviewed at Voxkera `e60fc6d` / Tower `d1241b8` on 2026-11-04.
The backlog permits promoting scene algorithms only after real reuse outside
Tower. Searching the production imports in Voxkera packages/examples and Tower
client/shared/server/voxel-lab finds one production consumer for the new
`SceneManifestStore`, `createSceneManifestRuntime` and `createSceneOutliner`:
Tower's `ritual-lab.ts`. Tests are verification callers, not a second game.

| Module | Current responsibility | Promotion decision |
| --- | --- | --- |
| sanctum presets/generator | Tower composition, caster, materials and gate policy | Keep authored game content in Tower |
| ritual stage preset | Tower review camera/lighting | Keep local until another actual consumer |
| local manifest/store/outliner | Allowlisted ritual parameters and instances | One production consumer; keep local |
| public SceneKitSpec/buildSceneKit | Existing neutral scene contract/render adapter | Already used via public package roots |

Gate outcome: **reviewed, extraction not triggered**. This is not a missing
engine migration or permission blocker. E4-03 remains the working demonstration;
E5 research can proceed. A future promotion needs two concrete consumers, a
dependency/transfer list, ADR/public API review, packed consumers and game
regressions. No Tower artwork or scene-specific schema is copied into core.
