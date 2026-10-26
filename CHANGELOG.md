# Changelog

## Unreleased

- Add repository and issue-tracker links, descriptions and search keywords to the six library manifests for the next npm release.
- Expand the root and package READMEs with installation examples, documentation links, release badges and the browser screenshot gallery.
- Add contributor guidance and GitHub issue / pull-request templates.

These documentation and metadata updates do not alter the published `0.1.0` artifacts.

## 0.1.0

First public MIT-licensed npm release of six `@voxkera/*` packages, extracted from Tower:

- Renderer-independent recipe compilation, character validation, grid/navigation math, scene contracts and voxel geometry.
- Babylon.js adapters for voxel meshes, character rigs, scene kits, materials and effects, with `@babylonjs/core@7.54.3` as a peer dependency.
- ESM exports, TypeScript declarations and package-root public APIs.
- Standalone character editor and deterministic example / test fixtures.
- Package boundary checks, API snapshots, isolated npm pack consumers and production browser verification.

Tower consumes compiled npm artifacts. Game content, gameplay and networking remain in Tower.
