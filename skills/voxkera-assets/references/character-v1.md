# Character v1 contract

Structural authority: `characterRecipeJsonSchema()` from the installed
`@voxkera/engine-recipe`. The bundled `character.schema.json` is generated from
that export; the repository smoke test rejects drift. This guide explains the
semantics JSON Schema cannot guarantee.

Required root fields: `formatVersion:1`, `kind:"character"`, `id`, `palette`,
`parts`, `sockets`, `clips`, `budget`, `quality`. Unknown fields are errors, including
`source`, `metadata`, `materials`, `rig`, `animations`, `position` on a part, or
any `scale` / rest rotation. IDs match `^[A-Za-z][A-Za-z0-9_-]{0,63}$`.

- Palette entries: `{id,color:[r,g,b]}` with components 0..1. Optional `surface`
  requires `emissive:[r,g,b]` and `emissiveStrength` 0..4; `specular` is optional.
- Part: `{id,parent?,pivot:[x,y,z],shapes:[...]}`. Exactly one root omits `parent`;
  other parents must exist; no cycles, duplicate IDs, or reliance on array order.
  Empty `shapes` is useful for a joint; the asset as a whole needs sampled geometry.
- Box: `{kind:"box",min:[x,y,z],max:[x,y,z],color:"paletteId"}`. Both integer
  endpoints are included, min <= max, coordinates -256..256.
- Ellipsoid: `{kind:"ellipsoid",center:[x,y,z],radii:[rx,ry,rz],color:"paletteId"}`.
  Center coordinates -256..256; positive radii <=64. Samples integer voxel centres;
  a tiny offset ellipsoid may contain no voxel and fail compilation.
- Shapes later in the same part overwrite previous colors in overlapping cells.
  Different parts are meshed independently: overlapping limbs do not fuse.
- Socket: `{id,part,position:[x,y,z]}`. Rest geometry, pivots and socket positions
  are absolute model-grid positions, including for children. Sockets follow owner
  motion. They are not parent-local positions and do not impose game behavior.
- Clip: `{id,duration,loop,tracks,events?}`. Duration .001..60 seconds; track
  `{part,interpolation:"linear"|"step",keys:[{time,rotation,translation}]}`.
  Rotation is rest-relative `[X,Y,Z]` radians composed YXZ, not degrees. Keys strictly
  increase within duration; one track per part per clip. Linear Euler interpolation
  is component-wise, not quaternion SLERP. Loops wrap; nonloops clamp; untracked
  parts return to rest when another pose is sampled. Events `{id,time}` are ordered
  notifications, never damage/physics/cooldown instructions.
- `quality:{criticalFeatures:["..."],requiredViews:["front","side","back","three-quarter"]}`
  describes inspection targets, not a verdict. Required views must be unique.

Host ceilings: 1,000,000 JS string characters; 128 parts; 64 shapes/part; 32 palette
entries; 128 sockets; 32 clips; 128 tracks/clip; 256 keys/track; 8192 keys total;
128 events/clip. `budget` requires positive integer `maxCandidateCells` <=250000,
`maxMeshingCells` <=250000, `maxVoxels` <=100000. Asset budgets may only tighten limits.
Candidate cells sum every shape's lattice bounding volume, including overlaps.
Meshing cells sum whole per-part AABB volumes, including empty gaps. Voxels count
unique cells per part, not unique cells across the whole model.

No raw voxel lists, source-shape rotations, mesh URLs, skinning, IK, blend trees,
textures, CSG, code or expressions are supported by this recipe dialect. A stepped
box approximation of a sloped surface is possible, but does not add a sloped primitive.

Building `RecipeV3` uses `format_version:3`, units/registry, degrees and a separate
`compile` function producing Building v2 IR. It is not a newer Character version.
