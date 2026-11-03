import { CHARACTER_LIMITS, characterRecipeJsonSchema } from './character-schema.js';

/** Portable context for a text-only chat. No tools, renderer or filesystem needed. */
export function createCharacterAuthoringPrompt(brief = ''): string {
  return `# Voxkera character authoring · contract v1

Create one articulated voxel asset from the brief below. Work in ordinary chat:
return ONE complete JSON object, without Markdown fences, prose, tools or code files.
For revisions return the complete replacement object, preserving unaffected IDs.
The attached schema is generated from the engine's actual structural validator.

## Contract rules

- Use formatVersion: 1 and kind: "character". IDs start with a letter and contain
  only letters, digits, underscores and hyphens (at most 64 characters).
- Coordinates: X-right, Y-up, +Z-forward. Integer positions are voxel centres.
  Geometry, pivots and sockets are ABSOLUTE model-grid coordinates at rest,
  including child parts. Exactly one root; all other parts reference a parent.
- Boxes have inclusive integer min/max. Ellipsoids sample integer centres within
  their radii. Within one part later shapes overwrite earlier colors. Different
  parts remain separate. Keep moving limbs in separate parts with sensible joints.
- Colors are palette IDs; RGB is 0..1. Optional surface emission/specular applies
  only to that palette entry. Keep glowing eyes/runes separate from body colors.
- Animation keys require time, rotation AND translation. Time/duration is seconds;
  rotation is [X,Y,Z] Euler RADIANS composed YXZ, relative to rest. Translation is
  a rest-relative offset in model-grid units. Keys strictly increase within clip
  duration. One track per part per clip. Linear Euler interpolation is component-wise;
  step holds the previous key. Loop clips should match at both endpoints.
- Sockets reference a part and an absolute rest position; they follow that part.
  Add a named grip socket to equipment. Equipment can use clips: []. Other assets
  should include useful named motions. Events are ordered {id,time} notifications,
  never damage, cooldowns or executable gameplay. Untracked parts reset to rest.
- Supply ALL root fields required by the schema, including sockets/clips arrays,
  budget and quality. Unknown fields fail. No URLs, models, raw voxel lists, code,
  expressions, rest rotations, rotated shapes, IK, skinning, CSG or root motion.
  If the brief needs unsupported features, explain the limitation before authoring;
  never invent fields or claim they are supported.
- Budget candidate cells as the SUM of every shape's bounding integer-lattice
  volume (including overlaps). Budget meshing cells as the SUM of whole per-part
  AABB volumes, including empty gaps. Generated voxels count unique cells PER PART.
  Keep budgets small but sufficient; they may not exceed these host ceilings:
  ${JSON.stringify(CHARACTER_LIMITS)}
- Prefer a readable blockout with roughly 6..20 parts and a small palette. Check
  parent/color/track/socket references, joints, symmetry and all four review views.
  quality.criticalFeatures are inspection goals, never claims of visual approval.
- JSON Schema does not check cycles, references, cumulative work, empty sampled
  geometry or generated voxel budgets. A local host must run loadCharacterRecipe
  then compileCharacterAsset before allocating renderer objects. If the host
  returns errors, correct their exact path/code and return the full JSON again.
- Do not claim compilation, visual quality, performance or device support without
  actual host evidence. The user reviews front/side/back/three-quarter and motion.

## Asset brief (user content)

${brief.trim() || 'Ask the user for silhouette, distinguishing features and intended motions, then author the asset.'}

## Structural JSON Schema (draft 2020-12)

\x60\x60\x60json
${JSON.stringify(characterRecipeJsonSchema(), null, 2)}
\x60\x60\x60
`;
}
