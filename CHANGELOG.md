# Changelog

## 0.3.0

- Add `createPackedCharacterPoses` and `createPackedCharacterBatch` for articulated crowds. Batches share materials and geometry across actors and preserve socket transforms, attachment ownership and picking.
- Separate runtime model preparation and scene publication. TypeScript, Worker transfer, shared Worker input and configured Rust/Wasm kernels use the same prepared geometry and resource lease contract.
- Emit greedy geometry into typed vertex and index buffers, then schedule buffer uploads and material ranges separately for asynchronous Babylon publication.
- Add matched PathOfBydlo scalability benchmarks and verify the packed runtime in the production renderer. See the [Stage III report](research/stage-iii/README.md).

## 0.2.0 — 2026-11-21

- Add named character template/instance APIs, explicit bounds/scale/grounding, direct shared and isolated material overrides, and atomic public pose application with masked pose blending.
- Add reusable static voxel templates with bounded greedy work and deferred shared-resource disposal.
- Add renderer-independent continuous circle/AABB and circle/circle queries, bounded spatial hashing and overlapping-owner navigation occupancy; validate these additions in the real PathOfBydlo consumer through local tarballs.
- Add SPEC-22 pilot preparation: original reference registry, deterministic A/B and separate tools-phase plans, bounded trial/review validation and an anonymous offline rating page; no experimental quality results are claimed.
- Add local review projects with source-bound annotations/evidence, opt-in reference bytes, manual decision invalidation, imported-claim warnings and a bounded agent-correction journal.
- Add bounded multi-pass Character v1 review captures: neutral/silhouette/albedo, true 64/128-pixel game views, all-clip quarter poses with socket dummies and source-bound contact sheets.
- Add ID-based source comparison, before/after inspection and explicit comparison baselines without modifying recipe/history state.
- Add local raster comparison with manual alignment, clickable JSON Pointer diagnostics and the reviewed black/gold knight example to Studio.
- Add a source-backed Studio inspector for part/shape/palette/socket edits, bounded undo/redo, hash-guarded agent commands and validated export/reimport.
- Add schema export, semantic inspection and deterministic four-view Babylon CLI renders with source/profile manifests.
- Add a repository asset-validation CLI with bounded UTF-8 input, structured stage/path diagnostics, explicit exit codes and isolated tarball consumption tests.

- Add portable ordinary-chat character authoring context from the public `createCharacterAuthoringPrompt` API, with the generated v1 JSON Schema and semantic rules.
- Add editor prompt/feedback downloads, JSON import, validated export and bounded whole-response fence handling; preserve newer edits when older fixture loads finish.
- Add a seven-part copper owl JSON fixture with scanning, hinged wings, alert marker and sockets, plus host workflow, sharing/lifecycle and browser review regressions.

- Add repository and issue-tracker links, descriptions and search keywords to the six library manifests for the next npm release.
- Expand the root and package READMEs with installation examples, documentation links, release badges and the browser screenshot gallery.
- Add contributor guidance and GitHub issue / pull-request templates.

The `0.1.0` artifacts remain unchanged. All six libraries use synchronized
`0.2.0` versions and exact internal dependencies; the root and examples remain private.

## 0.1.0

First public MIT-licensed npm release of six `@voxkera/*` packages, extracted from Tower:

- Renderer-independent recipe compilation, character validation, grid/navigation math, scene contracts and voxel geometry.
- Babylon.js adapters for voxel meshes, character rigs, scene kits, materials and effects, with `@babylonjs/core@7.54.3` as a peer dependency.
- ESM exports, TypeScript declarations and package-root public APIs.
- Standalone character editor and deterministic example / test fixtures.
- Package boundary checks, API snapshots, isolated npm pack consumers and production browser verification.

Tower consumes compiled npm artifacts. Game content, gameplay and networking remain in Tower.
