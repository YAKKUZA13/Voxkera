import { z } from 'zod';

/** Host ceilings; recipe budgets can tighten, never increase them. */
export const CHARACTER_LIMITS = Object.freeze({
  jsonChars: 1_000_000, parts: 128, shapesPerPart: 64, sockets: 128,
  clips: 32, tracksPerClip: 128, keysPerTrack: 256, totalKeys: 8192,
  candidateCells: 250_000, meshingCells: 250_000, voxels: 100_000,
});

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const coordinate = z.number().min(-256).max(256);
const vector = z.tuple([coordinate, coordinate, coordinate]);
const cell = coordinate.int();
const cellVector = z.tuple([cell, cell, cell]);
const radius = z.number().positive().max(64);
const color = z.number().min(0).max(1);
const angle = z.number().min(-Math.PI * 32).max(Math.PI * 32);

const shape = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('box'), min: cellVector, max: cellVector, color: id }),
  z.strictObject({ kind: z.literal('ellipsoid'), center: vector,
    radii: z.tuple([radius, radius, radius]), color: id }),
]);
const key = z.strictObject({
  time: z.number().min(0).max(60),
  rotation: z.tuple([angle, angle, angle]).describe('Rest-relative Euler radians [X,Y,Z], YXZ composition (Babylon yaw/pitch/roll)'),
  translation: vector.describe('Rest-relative translation in model-grid units'),
});

/** Structural schema only. References, cycles and cumulative budgets need validation too. */
export const characterRecipeSchema = z.strictObject({
  formatVersion: z.literal(1),
  kind: z.literal('character'),
  id,
  palette: z.array(z.strictObject({ id, color: z.tuple([color, color, color]),
    surface: z.strictObject({
      emissive: z.tuple([color, color, color]), emissiveStrength: z.number().min(0).max(4),
      specular: z.tuple([color, color, color]).optional(),
    }).optional(),
  })).min(1).max(32),
  parts: z.array(z.strictObject({
    id, parent: id.optional(), pivot: vector.describe('Absolute model-grid joint position; not parent-local'),
    shapes: z.array(shape).max(CHARACTER_LIMITS.shapesPerPart),
  })).min(1).max(CHARACTER_LIMITS.parts),
  sockets: z.array(z.strictObject({ id, part: id, position: vector.describe('Absolute model-grid socket position at rest') })).max(CHARACTER_LIMITS.sockets),
  clips: z.array(z.strictObject({
    id, duration: z.number().min(.001).max(60), loop: z.boolean(),
    events: z.array(z.strictObject({ id, time: z.number().min(0).max(60) })).max(128).optional(),
    tracks: z.array(z.strictObject({
      part: id, interpolation: z.enum(['linear', 'step']),
      keys: z.array(key).min(1).max(CHARACTER_LIMITS.keysPerTrack),
    })).min(1).max(CHARACTER_LIMITS.tracksPerClip),
  })).max(CHARACTER_LIMITS.clips),
  budget: z.strictObject({
    maxCandidateCells: z.number().int().positive().max(CHARACTER_LIMITS.candidateCells),
    maxMeshingCells: z.number().int().positive().max(CHARACTER_LIMITS.meshingCells),
    maxVoxels: z.number().int().positive().max(CHARACTER_LIMITS.voxels),
  }),
  quality: z.strictObject({
    criticalFeatures: z.array(z.string().min(1).max(240)).min(1).max(24),
    requiredViews: z.array(z.enum(['front', 'side', 'back', 'three-quarter'])).min(1).max(4),
  }),
});

export type CharacterRecipeV1 = z.infer<typeof characterRecipeSchema>;
export type CharacterShape = CharacterRecipeV1['parts'][number]['shapes'][number];
export type CharacterClip = CharacterRecipeV1['clips'][number];
export type CharacterKey = CharacterClip['tracks'][number]['keys'][number];

/** Fresh JSON-serializable schema for editors/agents; no renderer or filesystem required. */
export function characterRecipeJsonSchema() {
  return z.toJSONSchema(characterRecipeSchema, { target: 'draft-2020-12' });
}
