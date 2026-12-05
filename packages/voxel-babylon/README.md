# @voxkera/voxel-babylon

Babylon.js rendering adapter for Voxkera: voxel meshes, material regions, character rigs, sockets, attachments and lighting stages. Re-exports the renderer-independent voxel-core API.

[npm](https://www.npmjs.com/package/@voxkera/voxel-babylon) · [Source](https://github.com/YAKKUZA13/Voxkera/tree/main/packages/voxel-babylon) · [Guide](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/voxel-babylon-guide.md) · [MIT](https://github.com/YAKKUZA13/Voxkera/blob/main/LICENSE)

## Install

```sh
npm install @voxkera/voxel-babylon @babylonjs/core@7.54.3
```

## Create a mesh in your scene

```ts
import type { Scene } from '@babylonjs/core/scene.js';
import { buildVoxelMeshGreedy } from '@voxkera/voxel-babylon';

export function createVoxelMarker(scene: Scene) {
  return buildVoxelMeshGreedy(scene, [
    { x: 0, y: 0, z: 0, sx: 1, sy: 1, sz: 1, color: [0.2, 0.6, 0.5] },
  ], { name: 'marker', normalize: false, flat: true });
}
```

The application provides Babylon.js **7.54.3** as a peer dependency. ESM JavaScript and TypeScript declarations are included. Import the package root; source subpaths are not exported.

Version 0.2.0 exposes named `CharacterTemplate` / `CharacterInstance`
handles, explicit bounds/grounding, shared or isolated material overrides,
`applyPose`, and `createVoxelMeshTemplate` for static shared-geometry families.
See [contracts, ownership and examples](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/engineering/character-and-geometry-api.md).

For browser batches, `createRuntimeModelPipeline` prepares recipes in module
workers and publishes geometry and shared-template instances across frames.
See the [runtime model API and resource limits](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/engineering/character-and-geometry-api.md#asynchronous-runtime-models).

Use Bundler module resolution. With TypeScript 6, set `skipLibCheck: true` for Babylon's upstream declarations. See [TypeScript compatibility](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/typescript-compatibility.md) and the [standalone character editor](https://github.com/YAKKUZA13/Voxkera/tree/main/examples/character).
