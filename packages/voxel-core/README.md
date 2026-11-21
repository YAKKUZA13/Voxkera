# @voxkera/voxel-core

Renderer-independent voxel geometry, greedy meshing, SDF composition, traversal, VOX import/export and character animation. Compute data independently of a rendering backend.

[npm](https://www.npmjs.com/package/@voxkera/voxel-core) · [Source](https://github.com/YAKKUZA13/Voxkera/tree/main/packages/voxel-core) · [Public API](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/public-api.md#voxkeravoxel-core) · [MIT](https://github.com/YAKKUZA13/Voxkera/blob/main/LICENSE)

## Install

```sh
npm install @voxkera/voxel-core
```

## Generate geometry without a renderer

```js
import { computeGreedyGeometry } from '@voxkera/voxel-core';

const geometry = computeGreedyGeometry([
  { x: 0, y: 0, z: 0, sx: 1, sy: 1, sz: 1, color: [0.2, 0.6, 0.5] },
], true);
console.log(geometry.indices.length / 3); // 12 triangles
```

Greedy meshing accepts unit voxels. Geometry contains positions, indices, vertex colors and normals. See the [character contract](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/character-contract.md) for compiled character assets, clips and animation.

Since 0.2.0, `blendCharacterPoses` composes sparse rest-relative poses with an
explicit weight and exact part mask, without mutating inputs. See the
[pose composition example](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/engineering/character-and-geometry-api.md#pose-composition).

ESM JavaScript and TypeScript declarations are included. Strict NodeNext is supported. This package does not require Babylon or browser globals. Import the package root; source subpaths are not exported.
