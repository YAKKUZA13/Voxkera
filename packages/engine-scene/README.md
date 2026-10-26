# @voxkera/engine-scene

Renderer-independent scene-kit contracts, validation, deterministic randomness and fragment composition. Describe scenes as data before connecting a renderer.

[npm](https://www.npmjs.com/package/@voxkera/engine-scene) · [Source](https://github.com/YAKKUZA13/Voxkera/tree/main/packages/engine-scene) · [Public API](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/public-api.md#voxkeraengine-scene) · [MIT](https://github.com/YAKKUZA13/Voxkera/blob/main/LICENSE)

## Install

```sh
npm install @voxkera/engine-scene
```

## Seed a reproducible scene

```js
import { createSceneRandom } from '@voxkera/engine-scene';

const random = createSceneRandom(42);
const position = [random.range(-5, 5), 0, random.range(-5, 5)];
const variant = random.pick(['stone', 'moss']);
console.log({ position, variant });
```

The same seed and call order produce the same sequence. Use `validateSceneKit`, scene fragments and navigation blockers for composed scene data; connect `@voxkera/scene-babylon` to render it.

ESM JavaScript and TypeScript declarations are included. Strict NodeNext is supported. This package does not require Babylon or browser globals. Import the package root; source subpaths are not exported.
