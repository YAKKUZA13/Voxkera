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

### Opt-in rigid fragments

`createRigidCharacterTemplate(scene, compiledAsset, rigidLeaves, options)` returns
`{ template, report }`. Supply only opaque, permanently fixed child IDs. The
ordinary template remains the default. The grouped renderer preserves logical
pose nodes but a merged leaf shares its parent's mesh and pick identity. Do
not supply parts that external code moves, hides, replaces or picks separately.
The report lists merged owners and skipped candidates. Merged templates reject
alpha overrides. Benchmark both paths with your own clips and camera. Draw
order can affect pixels at intersections even when triangle data matches.

### Opt-in palette ranges

Pass `{ compactMaterials: true }` to `createRigidCharacterTemplate` to join
adjacent opaque ranges that share effective tint, specular and illumination
mode. Use an empty leaf list for material compaction alone. Vertex colours,
AO, indices and triangles are preserved. On WebGL2 with float textures,
varying emission uses a nearest-sampled RGBA32F palette and two normalized
bytes per vertex on affected meshes. Other backends require equal emission.
`report.materials` records initial range counts and extra UV and palette bytes.
The UV bytes are included in the template geometry footprint. The texture is
shared across instances and accounted separately.

Use the override APIs to change materials. A uniform hit tint preserves the
compact layout. Incompatible overrides restore the original ranges for that
material set. Initial transparency skips rigid merging when this option is
enabled. If leaves have already merged, the opaque-only restriction still
applies. Keep the default path for consumers that depend on palette submesh
indices, custom material mutations or per-material picking.

### Opt-in screen-space character LOD

```ts
const { template, report } = createCharacterLodTemplate(scene, compiled.asset, {
  targetHeight: 3, origin: 'ground', compactMaterials: true,
  thresholds: [192, 96], hysteresis: 12,
});
const rig = template.instantiate();
```

Prepare once during loading. A single pose hierarchy drives all prebuilt
visuals. Register all meshes, including disabled alternates, as shadow
casters. The active camera selects a level before scene rendering. Inspect
`rig.lod.level` and `rig.lod.pixels` or call `rig.lod.update(camera)` after
changing a camera outside rendering. The estimate uses rest height, maximum
world-axis scale, projection and viewport. Each threshold has a dead band in
render pixels. The original geometry is used up close. Distant levels merge
coplanar same-material rectangles and approximate their baked shading.

`report.triangles` gives active triangle counts for the three levels.
`getCharacterTemplateFootprint(template)` counts all resident geometry.
Dispose the rig and template as usual. This synchronous option targets one
active camera, ordinary rigs, shared instances and packed crowds. Do not
externally toggle individual visual meshes or freeze the active mesh list
during camera changes.

### Packed crowds

Pass a direct or pipeline-prepared template to the same batch factory.

```ts
const batch = createPackedCharacterBatch(template, {
  capacity: 512, bounds: 'affine', highlight: { all: { tint: [1, .55, .55] } },
});
if (batch) {
  const handle = batch.spawn(0, 0, 0);
  batch.applyPose(handle, pose);
  batch.setHighlighted(handle, hurt);
  batch.sync();
  // On removal, release the handle and sync before drawing again.
  // The batch owner calls batch.dispose() on teardown.
}
```

Use ordinary instances when the factory returns `undefined` (no instancing
or a translucent template) and for individual bosses. Allocate another
batch when full. Register all batch meshes including disabled ones once.
Filter picks by enabled mesh and use the owning batch's
`resolvePick(mesh, thinInstanceIndex)` immediately. Rows may move when a
character changes level or tint. Keep the batch and handle together.

Call `sync()` after simulation changes. Each actor uses its own projected
height and hysteresis. Camera-only changes also update before rendering.
Per-part alternates share one pose hierarchy and socket set. Budget matrix
storage for every prepared visual in every tint group, including inactive
ones, at 64 bytes per slot per mesh. Mixed levels can require more draws
than compact materials alone.

### Optional prepared model cache

```ts
const cache = createRuntimeModelCache({ maxBytes: 32 * 1024 ** 2, maxEntries: 8 });
const pipeline = createRuntimeModelPipeline(scene, {
  cache, maxModelBytes: 16 * 1024 ** 2, maxPreparedBytes: 32 * 1024 ** 2,
});
// Optional offline build output. A missing or rejected packet is a cache miss.
if (packetBytes) await cache.restore(packetBytes, trustedManifest.sha256);
const model = await pipeline.create(recipeBytes, {
  geometry: { kind: 'lod' },
  template: { compactMaterials: true, origin: 'ground', targetHeight: 3 },
});
```

Generate the optional artifact with `await precompileRuntimeModel(recipeBytes,
{ geometry: { kind: 'lod' }, maxModelBytes: 16 * 1024 ** 2 })` in a build process.
Ship the returned SHA-256 in a separately trusted manifest. Never take the
expected digest from untrusted storage alongside the bytes. The application
owns storage and retrieval. Supply the original UTF-8 bytes on every load.
Keys depend on exact source bytes, adapter and packet versions, byte order
and geometry profile. Omit geometry for default preparation or use
`{ kind: 'rigid', leaves: [...] }` with the rigid-part restrictions above.
LOD thresholds, placement and materials are resolved at publication time.

The LRU is caller-owned across scenes. Its separate byte limit includes
pending imports. An oversize entry skips caching. Inspect `cache.status()`,
`model.timings.cache` and `model.timings.cacheKey`. Evict with
`cache.invalidate(key)` or `cache.clear()`. Existing templates stay live.
Dispose instances, templates and pipelines as usual. Caching needs Web Crypto
in a secure context. Pinned WASM backends bypass caching and support the base
profile only. The default pipeline remains uncached.
