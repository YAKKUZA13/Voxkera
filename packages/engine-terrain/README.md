# @voxkera/engine-terrain

Renderer-independent grid transforms, height sampling and navigation. Use the same math in a renderer, editor or headless simulation.

[npm](https://www.npmjs.com/package/@voxkera/engine-terrain) · [Source](https://github.com/YAKKUZA13/Voxkera/tree/main/packages/engine-terrain) · [Public API](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/public-api.md#voxkeraengine-terrain) · [MIT](https://github.com/YAKKUZA13/Voxkera/blob/main/LICENSE)

## Install

```sh
npm install @voxkera/engine-terrain
```

## Convert a cell to world coordinates

```js
import { gridToWorldData } from '@voxkera/engine-terrain';

const grid = { cols: 4, rows: 4, cellSize: 2 };
console.log(gridToWorldData(grid, 0, 0)); // { x: -3, y: 0, z: -3 }
```

The public API also includes height sampling, pathfinding and agent separation. Applications supply walkability and game rules.

Version 0.2.0 adds continuous circle/AABB and circle/circle sweeps,
bounded deterministic `SpatialHashXZ` queries and overlapping-owner
`DynamicNavigationGrid` occupancy. See the [geometry contracts and examples](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/engineering/character-and-geometry-api.md#continuous-xz-geometry).

ESM JavaScript and TypeScript declarations are included. Strict NodeNext is supported. This package does not require Babylon or browser globals. Import the package root; source subpaths are not exported.
