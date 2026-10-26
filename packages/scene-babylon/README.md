# @voxkera/scene-babylon

Babylon.js adapter for Voxkera scene kits, procedural materials, emitters and area-effect visuals. Render validated scene contracts with explicit resource cleanup.

[npm](https://www.npmjs.com/package/@voxkera/scene-babylon) · [Source](https://github.com/YAKKUZA13/Voxkera/tree/main/packages/scene-babylon) · [Public API](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/public-api.md#voxkerascene-babylon) · [MIT](https://github.com/YAKKUZA13/Voxkera/blob/main/LICENSE)

## Install

```sh
npm install @voxkera/scene-babylon @babylonjs/core@7.54.3
```

## Mount a scene kit

Given your Babylon `Scene` and authored `SceneKitSpec`, create a handle and dispose it when the kit leaves the scene:

```ts
import type { Scene } from '@babylonjs/core/scene.js';
import type { SceneKitSpec } from '@voxkera/engine-scene';
import { buildSceneKit } from '@voxkera/scene-babylon';

export function mountKit(scene: Scene, spec: SceneKitSpec) {
  const handle = buildSceneKit(scene, spec);
  return () => handle.dispose();
}
```

`SceneKitHandle` exposes meshes, sockets, colliders, resource counts and disposal. `AreaEffectRenderer` supplies effect visuals; applications supply gameplay rules.

The application provides Babylon.js **7.54.3** as a peer dependency. ESM JavaScript and TypeScript declarations are included. Import the package root; source subpaths are not exported.

Use Bundler module resolution. With TypeScript 6, set `skipLibCheck: true` for Babylon's upstream declarations. See [TypeScript compatibility](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/typescript-compatibility.md).
