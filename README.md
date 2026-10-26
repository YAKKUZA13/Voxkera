# Voxkera

Renderer-independent voxel, recipe, scene and terrain libraries with Babylon.js adapters. Private npm workspace monorepo; UNLICENSED. No RTS gameplay, Tower catalogs, auth, networking or server.

## What it can do

Actual browser captures from the standalone character example, Tower's Voxel Lab and the Tower RTS consumer. All images use the shipped `@voxkera/*` package APIs with Babylon 7.54.3 / WebGL. Scenes, models and gameplay are example/application content; they are not built-in engine assets.

| Articulated characters and socket equipment | Non-humanoid character recipes |
|---|---|
| ![Character recipe editor with an animated pose and attached sword](docs/media/showcase/character-attachments.png) | ![Lantern beetle recipe with separate parts and emissive material regions](docs/media/showcase/character-creature.png) |

JSON recipe validation and compilation, independent animation poses, named sockets and attachments. The editor consumes `engine-recipe`, `voxel-core` and `voxel-babylon` through their public APIs. Geometry sharing and lifecycle are covered by runtime tests; a still image does not measure performance.

| Procedural masonry, materials and lighting | Composed scene kits |
|---|---|
| ![Voxel masonry courtyard with recessed joints and emissive inlays](docs/media/showcase/materials-courtyard.png) | ![Tower-authored ritual fixture rendered through the generic scene-kit adapter](docs/media/showcase/scene-kit-ritual.png) |

Seeded voxel geometry, greedy meshing, per-region emission, shadow registration and a reusable lighting stage. The scene-kit example adds instanced primitives, PBR materials and emitters. The courtyard assembly and ritual diorama are Tower Lab fixtures.

| Greedy meshing inspector | Tower RTS integration |
|---|---|
| ![Greedy meshing inspector showing voxel and triangle counts for a Tower model](docs/media/showcase/greedy-meshing.png) | ![Tower RTS battlefield with procedural buildings and workers](docs/media/showcase/rts-overview.png) |

Greedy geometry and voxel statistics are engine capabilities. Tower combines the engine's grid/navigation, mesh/rig and effect APIs with its own terraced terrain renderer, camera, UI, economy and simulation. RTS rules and models remain in Tower.

| Procedural game buildings | Area-effect rendering |
|---|---|
| ![Tower's enemy fortress assembled from procedural voxel geometry](docs/media/showcase/rts-fortress.png) | ![A frost effect rendered over the Tower RTS battlefield](docs/media/showcase/rts-frost.png) |

The fortress is Tower-owned content. Effect visuals use the Babylon adapter; targeting, cooldowns, damage and AI belong to the game. [Meteor capture](docs/media/showcase/rts-meteor.png) · [capture provenance and reproduction](docs/showcase.md).

## Packages and development

Node 24+, npm 11.6.2. Run `npm ci`, `npm run ci`, and `npx playwright install chromium` followed by `npm run smoke:browser`. `npm run pack:artifacts` writes six versioned tarballs and an integrity manifest under `artifacts/packages/`. Tower vendors these tarballs and builds without this checkout.

Packages: `@voxkera/engine-recipe`, `@voxkera/engine-terrain`, `@voxkera/engine-scene`, `@voxkera/voxel-core`, `@voxkera/voxel-babylon`, `@voxkera/scene-babylon`. Import public package roots only. Babylon adapters require the host to provide exactly `@babylonjs/core@7.54.3`.

`npm --workspace @voxkera/example-character run dev` opens the character fixture editor on a local server. The editor consumes built public APIs; fixture JSON belongs to examples/tests, never the library API. Color palettes and recipe material resolution are injected by applications.

See [public API](docs/public-api.md), [character contract](docs/character-contract.md), [Babylon geometry/rig/stage guide](docs/voxel-babylon-guide.md), and [TypeScript compatibility](docs/typescript-compatibility.md). Babylon adapters use Bundler resolution; with TypeScript 6 use `skipLibCheck: true` for Babylon's upstream WebGPU declarations. Pure packages support strict NodeNext.

`npm run validate:character -- tests/fixtures/warden.json` validates a recipe through public APIs. `npm run demo:terrain` runs the portable heightmap/grid example retained from Tower.

## Publishing and static demos

[Publish the six npm packages and connect Tower](docs/publishing.md). The monorepo root and examples remain private. Public publication requires an explicitly selected license and access to the `@voxkera` scope; nothing in the default CI publishes packages.

Tower can already build its GitHub Pages RTS demo using committed `.tgz` artifacts, without an npm publication. Its `build:pages` mode handles a repository URL prefix and starts offline RTS without account/API restore. See the publishing guide for the registry path and Pages setup.

See `source-provenance.json` for original paths/hashes. The source Tower had uncommitted work, which was included deliberately. No remote or npm publication has been created.
