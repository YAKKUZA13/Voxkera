# CharacterRecipeV1: компактный синтаксический справочник

## Authority

**Always inspect installed** `@voxkera/engine-recipe` `characterRecipeJsonSchema()`; link to current source: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/character-schema.ts . This text is based on public 0.1.0 and not a substitute for actual JSON Schema/semantic validation.

## Top-level

```ts
{
  formatVersion: 1;
  kind: 'character';
  id: string; // regex ^[A-Za-z][A-Za-z0-9_-]{0,63}$
  palette: Array<{id:string;color:[number,number,number];surface?: {emissive:[number,number,number];emissiveStrength:number;specular?:[number,number,number]}}>;
  parts: Array<{id:string;parent?:string;pivot:[number,number,number];shapes:Shape[]}>;
  sockets: Array<{id:string;part:string;position:[number,number,number]}>;
  clips: Array<{id:string;duration:number;loop:boolean;events?:Array<{id:string;time:number}>;tracks:Track[]}>;
  budget: {maxCandidateCells:number;maxMeshingCells:number;maxVoxels:number};
  quality: {criticalFeatures:string[];requiredViews:Array<'front'|'side'|'back'|'three-quarter'>};
}
```

**Shape union:**

```ts
type Shape =
 | {kind:'box';min:[number,number,number];max:[number,number,number];color:string}
 | {kind:'ellipsoid';center:[number,number,number];radii:[number,number,number];color:string};
```

`box.min/max` MUST integer within [-256,256]; min <= max; ellipsoid center finite in [-256,256], radii positive <=64. Color IDs existing palette. RGB components 0..1.

`Track`:

```ts
{ part: string; interpolation: 'linear'|'step'; keys: Array<{
  time:number; rotation:[number,number,number]; translation:[number,number,number];
}> }
```

Key times seconds, within clip duration and ordered, rotation radians relative to rest, **YXZ Euler composition** despite `[X,Y,Z]` tuple. Pose seeking doesn't fire gameplay events.

## Coordinate convention

X right, Y up, +Z facing character's front; absolute model-grid positions for geometry, pivots and sockets. Voxel centres integers; box min/max include endpoints. Animation transforms are rest-relative and compiled through hierarchy.

## Count / compute budgets

Host max v0.1.0: JSON chars 1,000,000, parts 128, shapes per part 64, sockets 128, clips 32, tracks per clip 128, keys per track 256, keys total 8192; candidate and meshing cells 250,000; voxels 100,000; palette max 32. Do not choose budgets equal to max unless actually needed; small samples use smaller ceilings and test compile.

## Minimal construction approach

Use 1 core part, 1 separate head, 2 optional limbs, 2-4 palette swatches, 0–1 meaningful clip. Required `sockets` can be `[]`, `clips` can be `[]` in schema, but check semantic validator in installed version. `quality` critical features at least one; requiredViews at least one.

**Example**: see `examples/character-v1-starter.json` in implementation pack and canonical real fixture `tests/fixtures/warden.json` in repo. Do not copy `format_version:3` from Building recipes.

## Common errors

- Adding `position` to `parts[]` instead of `pivot`.
- Using degrees/XYZ order or local-to-parent pivot.
- Using color hex instead of `[0..1]` RGB and palette id.
- Calling a `capsule`/`sweep`/`mesh` shape in strict v1.
- Setting `clips` to named preset strings rather than structured tracks.
- Forgetting `budget` or `quality`, adding unknown top-level source metadata.
- Reusing same `part.id`/`socket.id`; assigning missing `parent`/`socket.part`.
- Giant sparse AABB causing excessive meshing despite few occupied voxels.
- Assuming scalar `scale` on part; no such field in v1.

## Validation (tool mode)

Root package API `loadCharacterRecipe(json)` gives `ok` result or errors; `validateCharacterRecipe` for object, `characterRecipeJsonSchema` for consumer schema. Continue to `compileCharacterAsset` from `@voxkera/voxel-core` using its actual signature. Existing monorepo example: `npm run validate:character -- tests/fixtures/warden.json`. Do not claim success without run.
