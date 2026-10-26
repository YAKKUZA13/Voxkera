# @voxkera/voxel-babylon

Babylon adapter for renderer-independent `@voxkera/voxel-core` geometry.

## Runtime character assets

```ts
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate } from '@voxkera/voxel-babylon';

const parsed = loadCharacterRecipe(jsonText);
if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
const built = compileCharacterAsset(parsed.recipe);
if (!built.ok) throw new Error(JSON.stringify(built.errors));
const family = createCharacterAssetTemplate(scene, built.asset);
const actor = family.instantiate();
actor.play(built.asset.recipe.clips[0]!.id, { fadeSeconds: .15 });
// Per simulation/render tick: const events = actor.advance(dtSeconds);
// Game code interprets notifications; the renderer never applies damage.
// actor.attach('weapon', equipment.root, modelGridScale, equipment.sockets.get('grip'));
actor.dispose(); family.dispose();
```

Skip `play` for static equipment with no clips. A template meshes each part once;
instances share geometry/materials, not transforms or animation clocks. Closing a
template forbids spawning but keeps live instances valid until their last disposal.
Do not mutate shared materials to recolor just one actor. `sampleClip` seeks without
emitting events; `resetPose` stops playback and restores rest. Crossfades snapshot
the currently displayed pose and blend toward the advancing incoming clip, not two
simultaneously advancing source clocks. Attachments inherit hierarchy disposal;
detach before disposing the owner if equipment must survive independently.

Babylon is pinned to 7.54.3. The adapter locally corrects its invalid WGSL vec3 clamp
in the emissive shader branch; dependency files and global ShaderStore are unchanged.
Do not remove the correction or upgrade Babylon without the native WebGPU visual gate.

## Geometry

```ts
import { createMasonryVoxels } from '@voxkera/voxel-core';
import { buildVoxelMeshGreedy } from '@voxkera/voxel-babylon';

const voxels = createMasonryVoxels({
  width: 80, height: 35, depth: 5,
  brickWidth: 14, brickHeight: 7,
  joint: 1, relief: 2, chipChance: 0.15, seed: 17,
});
const wall = buildVoxelMeshGreedy(scene, voxels, {
  name: 'wall', normalize: false,
});
wall.scaling.setAll(0.1); // one grid cell = 0.1 world units
```

`normalize` defaults to `true`: height 1, XZ centered, base at Y = -0.5.
Both naive and greedy builders support `normalize: false` to preserve cell coordinates.
Cell centers are integers and cell boundaries are at +/-0.5.
World bounding boxes remain responsive to subsequent mesh transforms.

Use `applyGreedyGeometry(mesh, geometry)` when creating a mesh with custom materials
or transforms. It converts the core's outward cross-product winding to Babylon's
native triangle convention without modifying the source arrays. Core normals remain
unchanged. Directly uploading core indices with default Babylon culling shows the
inside of the object; disabling backface culling conceals that defect.

Masonry is deterministic running-bond geometry with a closed one-cell backing,
recessed joints, per-brick relief and edge chips. `width` and `height` span the face;
`depth` bounds its thickness. `orientation: 'floor'` maps the face to XZ with relief
along +Y; the default wall faces +Z. The default candidate-cell budget is 250,000.
It generates unit cells, so cell density is controlled by mesh scale rather than
non-unit voxel sizes. This is a surface builder, not a structural damage simulator.

## Lighting stage

```ts
import { createVoxelStage } from '@voxkera/voxel-babylon';

const stage = createVoxelStage(scene, camera, {
  viewHeight: 12, pixelHeight: 540, shadowMapSize: 1024,
});
stage.addMesh(wall);
stage.addPointLight(position, color, 3, 6);
// Before reusing a mesh outside the stage:
stage.removeMesh(wall);
// When leaving the scene/preview:
stage.dispose();
```

Use one stage per scene. It provides an orthographic projection, a warm directional
key with a shadow map, cool hemispheric fill and up to two local point lights.
Disable the consumer's other lights if you want the stage's four-light setup;
existing lights and meshes are not disposed or silently disabled by the stage.

`setPixelHeight(360 | 540 | 0)` selects render height (0 = native resolution).
The nearest-sampled postprocess uses one scene render; it does not render a separate
copy of the scene. Its width follows the engine's backbuffer aspect ratio.
`setViewHeight()` changes orthographic framing. Engine resize updates projection and
render-target size. Mesh disposal automatically removes shadow registration.
`dispose()` is idempotent and restores camera projection, clear color and surviving
meshes' previous shadow-receiver flags.

Local lights are direct illumination without local shadow maps. This stage does
not implement voxel GI, SSAO, bloom, temporal camera snapping or a material system
for independently emissive voxel regions. Existing baked voxel AO and face tint
remain active. WebGL was verified; WebGPU is not an acceptance claim.

## Verification

Run `npm test` for geometry, material and stage lifecycle checks, then `npm run smoke:browser` for the character example. The game-specific gallery/courtyard and ritual fixtures remain in Tower voxel-lab. TypeScript adapter consumer requirements are documented in [compatibility](typescript-compatibility.md).
