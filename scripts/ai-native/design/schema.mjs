import { z } from 'zod';

const int = (min, max) => z.number().int().min(min).max(max);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const point = z.tuple([int(-150, 150), int(0, 200), int(-80, 80)]);
const weapon = z.strictObject({
  kind: z.enum(['staff', 'sword', 'axe', 'spear']),
  reach: int(12, 65),
  lean: int(-35, 35),
});
const limb = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,29}$/),
  kind: z.enum(['arm', 'stilt', 'blade', 'ribbon']),
  pair: z.boolean(),
  path: z.array(point).min(3).max(7),
  radius: int(1, 6),
  weapon: weapon.optional(),
  opposite: weapon.optional(),
});
export const characterDesignSchema = z.strictObject({
  kind: z.literal('character-design'),
  formatVersion: z.literal(1),
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  palette: z.strictObject({ shadow: hex, armor: hex, cloth: hex, trim: hex, light: hex }),
  // Each body station is [height, half width, half depth].
  torso: z
    .array(z.tuple([int(0, 175), int(2, 22), int(2, 18)]))
    .min(2)
    .max(9),
  coreY: int(0, 175),
  helm: z.strictObject({ radius: int(4, 10), crown: int(3, 18), halo: int(0, 24) }),
  robe: z
    .strictObject({ hemY: int(0, 150), width: int(3, 32), depth: int(2, 18), folds: int(2, 10) })
    .optional(),
  limbs: z.array(limb).min(1).max(14),
  features: z.array(z.string().min(1).max(180)).min(1).max(12),
});

export function parseDesign(input) {
  const result = characterDesignSchema.safeParse(input);
  if (!result.success)
    throw new Error(
      result.error.issues
        .slice(0, 8)
        .map((i) => '/' + i.path.join('/') + ' ' + i.message)
        .join('\n'),
    );
  const d = result.data,
    bottom = d.torso[0][0],
    top = d.torso.at(-1)[0];
  for (const [i, [y]] of d.torso.entries())
    if (i && y <= d.torso[i - 1][0]) throw new Error('/torso/' + i + ' heights must increase');
  if (d.coreY < bottom || d.coreY > top) throw new Error('/coreY must be on torso');
  if (d.robe && d.robe.hemY >= bottom) throw new Error('/robe/hemY must lie below torso');
  const seen = new Set();
  for (const [i, l] of d.limbs.entries()) {
    const fail = (msg) => {
      throw new Error('/limbs/' + i + ' ' + msg);
    };
    if (seen.has(l.id)) fail('duplicate id');
    seen.add(l.id);
    if (l.path[0][1] < bottom || l.path[0][1] > top) fail('root height must be on torso');
    if (l.pair && l.path.some(([x]) => x <= 0)) fail('paired paths use positive X');
    if (l.opposite && !l.pair) fail('opposite requires a pair');
    if ((l.weapon || l.opposite) && l.kind !== 'arm') fail('weapons require arm');
    for (let j = 1; j < l.path.length; j++)
      if (l.path[j].every((v, k) => v === l.path[j - 1][k])) fail('coincident joints');
  }
  return d;
}
export const designJsonSchema = () =>
  z.toJSONSchema(characterDesignSchema, { target: 'draft-2020-12' });
