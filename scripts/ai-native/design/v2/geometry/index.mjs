import { z } from 'zod';
import { CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { compileDesign } from '../../compile.mjs';
import { paint } from './profiles.mjs';

const int = (lo, hi) => z.number().int().min(lo).max(hi);
const delta = int(-256, 256);
const common = {
  part: z.string().regex(/^(torso|helm|robe|limb_[a-z][a-z0-9-]{0,29}_[ab]_([1-6]|gear))$/),
  offset: z.tuple([delta, delta, delta]).default([0, 0, 0]),
  pair: z.boolean().default(false),
  thickness: int(1, 8).default(2),
  accent: z
    .enum([
      'shadow',
      'armor',
      'cloth',
      'trim',
      'light',
      'lip',
      'edge',
      'patina',
      'fold',
      'flare',
      'steel',
    ])
    .default('edge'),
};
const axis = z.enum(['up', 'down', 'right', 'left']);
const shape = (kind, props) => z.strictObject({ kind: z.literal(kind), ...common, ...props });
const request = z
  .discriminatedUnion('kind', [
    shape('scythe', {
      axis: axis.default('up'),
      reach: int(6, 80),
      sweep: int(-48, 48).default(0),
      width: int(3, 24),
      bend: int(-24, 24),
    }),
    shape('claw', {
      axis: axis.default('down'),
      reach: int(5, 48),
      width: int(2, 12),
      bend: int(-24, 24),
    }),
    shape('pauldron', { radius: int(3, 18), rise: int(2, 14), thickness: int(1, 18).default(6) }),
    shape('armor', {
      face: z.enum(['front', 'back']).default('front'),
      halfWidth: int(3, 32),
      layers: int(2, 8),
      step: int(3, 12),
      bend: int(0, 12).default(0),
      taper: int(0, 4).default(0),
    }),
    shape('wing', { span: int(12, 72), rise: int(3, 48), drop: int(4, 40), feathers: int(3, 9) }),
    shape('chain', { links: int(2, 16), radius: int(2, 8), thickness: int(1, 3).default(1) }),
    shape('skull', { radius: int(4, 12), jaw: int(2, 8) }),
  ])
  .superRefine((r, ctx) => {
    function invalid(key, message) {
      ctx.addIssue({ code: 'custom', path: [key], message });
    }
    if (r.pair && /_b_(?:[1-6]|gear)$/.test(r.part))
      invalid('part', 'Start a mirrored limb pair on side a');
    if (r.pair && !r.part.startsWith('limb_') && r.offset[0] <= 0)
      invalid('offset', 'A pair on a central part needs a positive X offset');
    if (r.kind === 'armor' && r.halfWidth - (r.layers - 1) * r.taper < 2)
      invalid('taper', 'Leave at least two cells on either side of the final plate');
    if (r.kind === 'armor' && r.bend > r.halfWidth) invalid('bend', 'Bend cannot exceed halfWidth');
    if (r.kind === 'wing' && r.span < 3 * r.feathers)
      invalid('feathers', 'Allow at least three cells per feather');
    if (r.kind === 'chain' && r.thickness >= r.radius)
      invalid('thickness', 'Leave the centre of the link open');
    if (r.kind === 'claw' && r.bend === 0) invalid('bend', 'A hooked tip requires nonzero bend');
  });

export const geometrySchema = z.array(request).max(32);

// Keys are painter ids, never box-batch ids. Mirroring a limb changes the
// owning joint too. Offsets are measured from each joint in the rest pose.
export function compileGeometry(base, geometry, decorate) {
  const parsed = geometrySchema.safeParse(geometry);
  if (!parsed.success)
    throw new Error(
      parsed.error.issues
        .slice(0, 8)
        .map((i) => ['/geometry', ...i.path].join('/') + ' ' + i.message)
        .join('\n'),
    );
  const targets = new Map();
  for (const [index, r] of parsed.data.entries()) {
    for (const sign of r.pair ? [1, -1] : [1]) {
      const id = sign === 1 ? r.part : r.part.replace(/_a_(?=[1-6]$|gear$)/, '_b_');
      if (!targets.has(id)) targets.set(id, []);
      targets.get(id).push({ r, sign, label: `/geometry/${index} ${r.kind} @ ${id}` });
    }
  }
  const used = new Set();
  let result;
  try {
    result = compileDesign(base, {
      decorate(ctx) {
        const requests = targets.get(ctx.id);
        if (requests) {
          const cells = ctx.grid.snapshot();
          for (const { r, sign, label } of requests) {
            const [x, y, z] = ctx.pivot.map((v, i) => v + r.offset[i] * (i === 0 ? sign : 1));
            if (!cells.some((c) => c.x === x && c.y === y && c.z === z))
              throw new Error(`${label} /offset [${[x, y, z]}] misses original part`);
            used.add(label);
            try {
              paint(r, (u, v, w, color) => ctx.grid.dot(x + sign * u, y + v, z + w, color));
            } catch (e) {
              if (e.message.startsWith('Voxel budget')) throw e;
              throw new Error(label + ' ' + e.message, { cause: e });
            }
          }
          targets.delete(ctx.id);
        }
        decorate?.(ctx);
      },
    });
    if (Buffer.byteLength(JSON.stringify(result.recipe) + '\n') > CHARACTER_LIMITS.jsonChars)
      throw new Error(
        JSON.stringify({
          issues: [{ path: '/recipe', code: 'InputLimit', message: 'Recipe exceeds byte budget' }],
        }),
      );
  } catch (e) {
    // Preserve V1 budget codes and prefixes so a caller can lower detail
    // and retry. Keep unrelated decorator errors intact.
    if (!used.size) throw e;
    const labels = [...used];
    if (/^(Voxel|Part) budget exceeded/.test(e.message))
      throw new Error(e.message + ' Geometry: ' + labels.join(', '), { cause: e });
    let failure;
    try {
      failure = JSON.parse(e.message);
    } catch {
      throw e;
    }
    if (
      !failure?.issues?.some((i) =>
        ['MeshingBudget', 'CandidateBudget', 'InputLimit'].includes(i.code),
      )
    )
      throw e;
    throw new Error(
      JSON.stringify({ ...failure, geometry: labels, hint: 'Reduce span, thickness or count.' }),
      { cause: e },
    );
  }
  for (const list of targets.values())
    throw new Error(list[0].label + ' /part missing joint or mirrored counterpart');
  return result;
}
