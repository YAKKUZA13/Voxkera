# Character, prefab and XZ geometry APIs

These additive APIs are included in **0.2.0** and tested through packed library
consumers. Installing `0.1.0` does not obtain them. Existing Character v1 JSON and
default character transforms are unchanged.

## Character placement and public types

```ts
import { createCharacterAssetTemplate, type CharacterTemplate,
  type CharacterInstance } from '@voxkera/voxel-babylon';

// `scene` and a successful compileCharacterAsset(...).asset are supplied by the app.
const family: CharacterTemplate = createCharacterAssetTemplate(scene, asset, {
  targetHeight: 1.85,
  origin: 'ground',
});
const actor: CharacterInstance = family.instantiate();
actor.root.position.set(4, floorY, 2);
console.log(family.metadata.localBounds, family.metadata.ground);
```

Character v1 source positions and pivots are voxel coordinates; rotations remain
rest-relative YXZ Euler radians. Local geometry metadata describes the **rest
pose after template normalization and before the instance root transform**. It
is a frozen snapshot, not an animated bound or a gameplay hitbox.

- Default: `normalization: 'height'`, `origin: 'center'`, height 1. This preserves
  legacy placement, including the old +/-0.5 vertical extent.
- `targetHeight` changes the normalized height in local world units.
- `unitsPerVoxel` selects an explicit source-to-world scale and infers
  `normalization: 'none'`. It cannot be combined with `targetHeight` or explicit
  height normalization. `normalization: 'none'` alone uses scale 1.
- `origin: 'ground'` centres XZ and puts the lowest occupied surface at local Y=0.
  `'center'` centres occupied bounds in XYZ; `'source'` preserves the source
  origin while applying the selected scale.
- `sourceBounds`, `localBounds`, `size`, `ground` and `unitsPerVoxel` are available
  on both the template and its instances. Moving/scaling the root does not mutate
  metadata; the app can transform it to world space when needed.

Options are validated before renderer allocations. `dispose()` closes spawning;
shared resources survive until the last live instance is disposed. Instance
disposal is idempotent, including external root/scene disposal.

## Materials without temporary instances

```ts
family.setMaterialOverrides({ palette: {
  metal: { tint: [.8, .9, 1] }, // use a palette ID from this recipe
} });
const a = family.instantiate(), b = family.instantiate();
a.setMaterialOverrides({ all: { tint: [1, .55, .55] } });
// Only a owns separate material surfaces; geometry stays shared with b.
a.clearMaterialOverrides();
```

Overrides support `tint`, `emissive`, `emissiveStrength`,
`useEmissiveAsIllumination` and `alpha`. Tint multiplies authored vertex albedo;
omitted fields retain authored surfaces. A supplied emissive colour defaults its
strength to 1. Calls replace the respective override set; they do not accumulate.
Precedence is template all -> template palette -> instance all -> instance
palette. Shared template changes affect shared instances; isolated instances
keep their own surfaces until reset or explicitly updated. Repeated instance
updates reuse owned materials. Clearing/disposal releases them. Invalid palette
IDs or numeric values fail before mutating materials.

## Pose composition

```ts
import { sampleCharacterClip, blendCharacterPoses } from '@voxkera/voxel-core';
const legs = sampleCharacterClip(walkClip, walkSeconds);
const arms = sampleCharacterClip(castClip, castSeconds);
const pose = blendCharacterPoses(legs, arms, {
  weight: .8, mask: ['upperArmL', 'forearmL', 'upperArmR', 'forearmR'],
});
actor.applyPose(pose);
```

The mixer returns detached poses, preserves base entries absent from a sparse
overlay, and uses exact part IDs for masks (no implicit descendant expansion).
It follows the existing componentwise Euler/translation interpolation convention,
not quaternion, additive, IK or root-motion semantics. Weight is in [0,1].
Duplicate IDs/nonfinite values/invalid masks fail atomically. `applyPose` validates
all entries before applying them and resets omitted rig parts to rest; it does
not advance the instance's internal clip player. Applications should choose one
pose driver per frame. Combat hit timing stays in simulation.

PathOfBydlo has separate locomotion/action/hurt players and composes them here.
Action-instance identity controls restarts, so windup no longer replays frame 0.

## Static prefab families

```ts
import { createVoxelMeshTemplate } from '@voxkera/voxel-babylon';
const prop = createVoxelMeshTemplate(scene, voxels, { name: 'pillar', normalize: false });
const left = prop.instantiate({ position: [-2, 0, 0], scale: .25 });
const right = prop.instantiate({ position: [2, 0, 0], scale: .25 });
prop.dispose(); // closes spawning, keeps left/right alive
left.dispose(); right.dispose(); // releases the shared geometry/material
```

Inputs are unit, integer-position voxels with finite RGB in [0,1]. Greedy meshing
work is bounded by input count and occupied AABB volume before allocation.
Defaults are 100,000 input records and 1,000,000 meshing cells; configurable
ceilings are 1,000,000/16,000,000. Coordinates are bounded to +/-1,000,000. Empty
input produces an empty mesh, not a placeholder box. Normalization defaults to
the existing centred height-1 convention; `normalize: false` preserves cells.
Euler rotations are radians. The static surface uses one shared StandardMaterial;
voxel material IDs do not select separate surface materials in this API.

## Continuous XZ geometry

```ts
import { sweepCircleAabb, sweepCircleCircle, SpatialHashXZ,
  DynamicNavigationGrid } from '@voxkera/engine-terrain';
const hit = sweepCircleAabb({ x: 0, z: 0 }, { x: 10, z: 0 }, .5,
  { minX: 5, maxX: 6, minZ: -1, maxZ: 1 });
// hit.time = .45; hit.point is the moving centre {x:4.5,z:0}.
```

Both sweeps return `{time, point, normal, overlap}` or null. Time is a fraction of
the input segment; normals point outward from the stationary obstacle. AABB
corners are circular, rather than the false-positive corners of an expanded box.
Initial touching is a time-0 contact even while departing; `overlap` distinguishes
penetration. A movement solver can ignore non-entering time-0 contacts. Zero
motion, tangency, initial overlap and degenerate geometry have defined results.
Coordinates/radii must be finite and within +/-1e9; radii must be nonnegative.

`SpatialHashXZ<T>` returns broadphase candidates, including false positives, in
stable code-point ID order. Insertions replace IDs atomically and retain frozen
shallow snapshots: reinsert after movement. Item/cell/reference budgets bound
work. Narrow-phase collision and authoritative entity lookup belong to the app.

`DynamicNavigationGrid` stores independent owner contributions via
`setBlockedCells(owner, indices)` / `removeOwner(owner)`. Removing an obstacle
cannot clear another's occupancy. Replacements validate before mutation;
`snapshot()` returns a detached mask. Out-of-bounds cells are blocked.

These modules import no renderer or browser globals. PathOfBydlo permits only
this pure package in its domain geometry adapter; combat rules, obstacle flags,
damage, simulation ticks and UGC contracts remain game-owned.

## Verification

`npm run ci` covers package boundaries, types, API snapshots, runtime tests and
isolated packed consumers. `npm run smoke:browser` preserves the existing browser
gates. `npm run smoke:arpg` builds and checks a copied real ARPG against fresh
tarballs, then runs its production renderer/browser fixture. Set `ARPG_ROOT` if
the game is not at `../PathOfBydlo/voxkera-arpg`. Reports are written under
`artifacts/engineering/arpg-consumer/`; device performance is a separate gate.
