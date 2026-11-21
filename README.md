<div align="center">

# Voxkera

**Procedural voxels. Composable scenes. Animated characters.**

TypeScript libraries for voxel geometry, declarative assets and deterministic worlds, with Babylon.js rendering adapters.

[![npm](https://img.shields.io/npm/v/%40voxkera%2Fvoxel-babylon?color=cb3837&label=npm)](https://www.npmjs.com/package/@voxkera/voxel-babylon)
[![CI](https://github.com/YAKKUZA13/Voxkera/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/YAKKUZA13/Voxkera/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-ESM-3178c6)](docs/typescript-compatibility.md)

[Quick start](#quick-start) · [Packages](#packages) · [Showcase](#showcase) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md)

</div>

![Tower RTS battlefield built with Voxkera voxel assets](docs/media/showcase/rts-overview.png)

<p align="center"><sub>Voxkera in Tower: procedural buildings, voxel characters and an RTS battlefield rendered with Babylon.js / WebGL.</sub></p>

Build geometry and asset logic independently of the renderer, then connect the Babylon.js adapters when you need a scene. Four pure packages cover recipes, voxel math, scene contracts and grid navigation; two adapters handle Babylon meshes, rigs, materials and scene kits.

## Quick start

Add the voxel renderer to an existing Babylon.js application:

```sh
npm install @voxkera/voxel-babylon@0.2.0 @babylonjs/core@7.54.3
```

Create a small voxel mesh in your existing `Scene`:

```ts
import type { Scene } from '@babylonjs/core/scene.js';
import { buildVoxelMeshGreedy } from '@voxkera/voxel-babylon';

export function createVoxelMarker(scene: Scene) {
  return buildVoxelMeshGreedy(scene, [
    { x: 0, y: 0, z: 0, sx: 1, sy: 1, sz: 1, color: [0.2, 0.6, 0.5] },
    { x: 0, y: 1, z: 0, sx: 1, sy: 1, sz: 1, color: [0.9, 0.7, 0.3] },
  ], { name: 'marker', normalize: false, flat: true });
}
```

Use `@voxkera/voxel-core` for geometry without a renderer, or `@voxkera/engine-terrain` for grid and navigation utilities. Import public package roots only. Every library ships ESM JavaScript and TypeScript declarations.

The Babylon adapters currently require **Babylon.js 7.54.3**. With TypeScript 6, use Bundler resolution and `skipLibCheck: true` for upstream Babylon declarations. The pure packages support strict NodeNext. See [TypeScript compatibility](docs/typescript-compatibility.md).

## Packages

| Package | What it provides | Runtime |
| --- | --- | --- |
| [@voxkera/engine-recipe](https://www.npmjs.com/package/@voxkera/engine-recipe) | Recipe compilation, character schemas and validation | Renderer independent |
| [@voxkera/engine-terrain](https://www.npmjs.com/package/@voxkera/engine-terrain) | Grid transforms, height sampling and navigation | Renderer independent |
| [@voxkera/engine-scene](https://www.npmjs.com/package/@voxkera/engine-scene) | Scene contracts, validation, seeded randomness and fragments | Renderer independent |
| [@voxkera/voxel-core](https://www.npmjs.com/package/@voxkera/voxel-core) | Greedy meshing, SDFs, voxel traversal, VOX I/O and character animation | Renderer independent |
| [@voxkera/voxel-babylon](https://www.npmjs.com/package/@voxkera/voxel-babylon) | Voxel meshes, material regions, character rigs, sockets and lighting stages | Babylon.js adapter |
| [@voxkera/scene-babylon](https://www.npmjs.com/package/@voxkera/scene-babylon) | Scene-kit rendering, materials, emitters and area effects | Babylon.js adapter |

Version **0.2.0**, under MIT, adds explicit character grounding and materials,
masked pose composition, static voxel templates and continuous XZ geometry.
Voxkera is in early development; review the [changelog](CHANGELOG.md) and public API when upgrading.

## Showcase

Actual browser captures from the standalone character example, Tower's Voxel Lab and the Tower RTS consumer. All images use the shipped `@voxkera/*` package APIs with Babylon 7.54.3 / WebGL. Scenes, models and gameplay are example/application content; they are not built-in engine assets.

| Articulated characters and socket equipment | Non-humanoid character recipes |
|---|---|
| ![Character recipe editor with an animated pose and attached sword](docs/media/showcase/character-attachments.png) | ![Lantern beetle recipe with separate parts and emissive material regions](docs/media/showcase/character-creature.png) |

JSON recipe validation and compilation, independent animation poses, named sockets and attachments. The editor consumes `engine-recipe`, `voxel-core` and `voxel-babylon` through their public APIs. Geometry sharing and lifecycle are covered by runtime tests; a still image does not measure performance.

| Procedural masonry, materials and lighting | Composed scene kits |
|---|---|
| ![Voxel masonry courtyard with recessed joints and emissive inlays](docs/media/showcase/materials-courtyard.png) | ![Tower-authored ritual fixture rendered through the generic scene-kit adapter](docs/media/showcase/scene-kit-ritual.png) |

Seeded voxel geometry, greedy meshing, per-region emission, shadow registration and a reusable lighting stage. The scene-kit example adds instanced primitives, PBR materials and emitters. The courtyard assembly and ritual diorama are Tower Lab fixtures.

| Greedy meshing inspector | Tower RTS effect integration |
|---|---|
| ![Greedy meshing inspector showing voxel and triangle counts for a Tower model](docs/media/showcase/greedy-meshing.png) | ![Meteor area effect over the Tower RTS battlefield](docs/media/showcase/rts-meteor.png) |

Greedy geometry and voxel statistics are engine capabilities. Tower combines the engine's grid/navigation, mesh/rig and effect APIs with its own terraced terrain renderer, camera, UI, economy and simulation. RTS rules and models remain in Tower.

| Procedural game buildings | Area-effect rendering |
|---|---|
| ![Tower's enemy fortress assembled from procedural voxel geometry](docs/media/showcase/rts-fortress.png) | ![A frost effect rendered over the Tower RTS battlefield](docs/media/showcase/rts-frost.png) |

The fortress is Tower-owned content. Effect visuals use the Babylon adapter; targeting, cooldowns, damage and AI belong to the game. [Meteor capture](docs/media/showcase/rts-meteor.png) · [capture provenance and reproduction](docs/showcase.md).

## Try the character editor

For repository development, use **Node.js 24+** and **npm 11.6.2**:

```sh
git clone https://github.com/YAKKUZA13/Voxkera.git
cd Voxkera
npm ci
npm run build
npm --workspace @voxkera/example-character run dev
```

Open the local URL printed by Vite. Edit character recipes, inspect parts, change poses and attach equipment. The editor consumes the built public APIs; fixture JSON stays in the examples and tests. Color palettes and recipe material resolution are injected by applications.

The **Create with a chat** workflow exports a self-contained prompt for an ordinary chat, imports its JSON response and sends validation errors or visual revision notes back as a file. See [chat authoring](docs/chat-authoring.md). No model API key or repository access is needed in the authoring chat.

Repository development also includes the [asset CLI and source-backed Studio](docs/README.md), plus isolated geometry and streaming experiments. [Stage progress](docs/ai-native/development-progress.md) records implementation commits, measured results and open release gates. Repository tools/examples and research helpers remain separate from library package exports. See [character and geometry APIs](docs/engineering/character-and-geometry-api.md) for the 0.2.0 contracts and consumer checks.

[Copper Relay](examples/asset-game/README.md) is a separate playable consumer of
an actual Studio export: click/WASD movement, cell pickup/delivery, independent
shared-template characters and a socket attachment. After building, run
`npm --workspace @voxkera/example-asset-game run dev -- --port 5174`.
The [delivery report](docs/ai-native/game-consumer.md) tracks source hashes,
isolated tarball verification and the Studio-to-game recording.

## Documentation

- [Documentation index](docs/README.md) — choose a package and find the relevant guide.
- [Public API](docs/public-api.md) — exported symbols and declaration snapshots.
- [Character contract](docs/character-contract.md) — recipes, clips, sockets and attachments.
- [Babylon guide](docs/voxel-babylon-guide.md) — geometry, rigs, materials and stages.
- [TypeScript compatibility](docs/typescript-compatibility.md) — supported consumer settings.

`npm run validate:character -- tests/fixtures/warden.json` validates a recipe through public APIs. `npm run demo:terrain` runs the portable heightmap/grid example.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) for package boundaries and checks. Report reproducible bugs or propose changes through [GitHub Issues](https://github.com/YAKKUZA13/Voxkera/issues).

```sh
npm run ci
npx playwright install chromium
npm run smoke:browser
```

CI checks builds, types, package boundaries, API snapshots, runtime tests, isolated packed consumers and the production browser example. It does not publish packages.

## Publishing and static demos

[Publish the six npm packages and connect Tower](docs/publishing.md). The monorepo root and examples remain private. Public publication requires an explicitly selected license and access to the `@voxkera` scope; nothing in the default CI publishes packages.

Tower builds its GitHub Pages RTS demo from public npm packages pinned in its lockfile. A vendored `.tgz` transport remains available as a fallback. Its `build:pages` mode handles a repository URL prefix and starts offline RTS without account/API restore. See the publishing guide for Pages setup.

## License

[MIT](LICENSE) © 2026 YAKKUZA13 and Voxkera contributors.

Voxkera was extracted from Tower. Original paths and hashes are retained in [source-provenance.json](source-provenance.json). The six [npm libraries](https://www.npmjs.com/org/voxkera) use synchronized versions; the original `0.1.0` release stays immutable. GitHub Pages deployment is a separate step in the Tower repository.
