import assert from 'node:assert/strict';
import { z } from 'zod';
import { decodePng } from '../../../../png-visual-gate.cjs';

export const clips = [
  'idle',
  'walk',
  'hurt',
  'die',
  'boss-slam',
  'boss-sweep',
  'boss-channel',
  'boss-ring',
];
const arena = { arena: 4, hit: 20, windup: 83, impact: 96, recovery: 118 };
export const camera = {
  studio: {
    size: [640, 640],
    target: [0, 1.5, 0],
    radius: 12,
    half: '0.555 * max(hypot(width,depth),height)',
    radians: {
      front: [Math.PI / 2, Math.PI / 2],
      side: [0, Math.PI / 2],
      back: [-Math.PI / 2, Math.PI / 2],
      quarter: [Math.PI * 0.32, 1.29],
      clips: [Math.PI * 0.38, 1.36],
    },
    pose: 0.5,
    walkStep: 0.25,
    floorSamples: 13,
  },
  combat: {
    size: [960, 720],
    seed: 42,
    role: 'frost-warden',
    quality: 'low',
    height: 10,
    targetOffset: [0.4, 0, -2],
    ticks: arena,
  },
  guard: { maxLoss: 0.2, maxGrowth: 0.7, combatBox: [494, 84, 660, 316] },
};
const views = [
  'front',
  'side',
  'back',
  'quarter',
  ...clips.map((id) => 'clip-' + id),
  'clip-walk-step',
  ...Object.keys(arena),
];
const range = z.tuple([z.number().nonnegative(), z.number().positive()]).refine(([a, b]) => a <= b);
const region = z.strictObject({
  view: z.enum(views),
  box: z.array(z.int().nonnegative()).length(4),
});
const steps = z
  .array(z.int().min(1).max(6))
  .min(1)
  .max(3)
  .refine((a) => a.every((n, i) => !i || n > a[i - 1]));
export const targetSchema = z
  .strictObject({
    source: z.string().trim().min(12),
    feature: z.string().trim().min(1),
    metric: z.enum(['minimum', 'ratio']),
    regions: z.tuple([region, region]),
    range,
    minGain: z.number().positive(),
    edit: z.union([
      z.strictObject({ limb: z.string().min(1), steps }),
      z.strictObject({ waist: z.int().nonnegative(), steps }),
    ]),
    guards: z.array(region.extend({ range })).min(1).max(32),
  })
  .refine((t) => (t.metric === 'minimum' ? 'limb' in t.edit : 'waist' in t.edit));

export function proposals(base, target, value) {
  const [min, max] = target.range;
  if (value >= min && value <= max) return [];
  const { limb, waist, steps } = target.edit;
  const index = limb ? base.limbs.findIndex((l) => l.id === limb) : waist;
  const before = limb ? base.limbs[index]?.radius : base.torso[index]?.[1];
  assert(before !== undefined, 'Unknown edit location');
  // Increase the limiting radius or narrow the denominator of the chest/belt ratio.
  const direction = (value < min ? 1 : -1) * (limb ? 1 : -1);
  return steps.flatMap((step) => {
    const after = before + direction * step;
    if (limb ? after < 1 || after > 6 : after < 2 || after > 22) return [];
    const design = structuredClone(base);
    if (limb) design.limbs[index].radius = after;
    else design.torso[index][1] = after;
    return [
      {
        design,
        edit: {
          path: limb ? '/limbs/' + index + '/radius' : '/torso/' + index + '/1',
          before,
          after,
          observed: value,
        },
      },
    ];
  });
}

// The glacier warning area is red-biased. Sample neutral steel against it, not the whole arena.
function mask(bytes, view) {
  const battle = Object.hasOwn(arena, view);
  const { width, height, pixels: p, channels: c } = decodePng(bytes);
  assert.deepEqual(
    [width, height],
    battle ? camera.combat.size : camera.studio.size,
    view + ' resolution',
  );
  const [l, t, r, b] = battle ? camera.guard.combatBox : [0, 0, width, height];
  const bits = new Uint8Array(width * height);
  let count = 0;
  for (let y = t; y < b; y++)
    for (let x = l; x < r; x++) {
      const k = y * width + x,
        i = k * c;
      assert(c === 3 || p[i + 3] === 255, view + ' transparent pixel');
      const hit = battle
        ? p[i] - p[i + 1] < 12
        : Math.max(Math.abs(p[i] - p[0]), Math.abs(p[i + 1] - p[1]), Math.abs(p[i + 2] - p[2])) >
          12;
      if (hit) {
        bits[k] = 1;
        count++;
      }
    }
  assert(count > 100 && count < (r - l) * (b - t) * 0.85, view + ' empty or flooded frame');
  return { width, bits, count, bounds: [l, t, r, b] };
}

function readBand({ bits, width, bounds }, { view, box }) {
  const [l, t, r, b] = box;
  assert(
    l >= bounds[0] && t >= bounds[1] && r <= bounds[2] && b <= bounds[3] && l < r && t < b,
    view + ' invalid region',
  );
  let pixels = 0;
  for (let y = t; y < b; y++) for (let x = l; x < r; x++) pixels += bits[y * width + x];
  assert(pixels > 0, view + ' empty region ' + box);
  return { view, box, pixels, pxPerRow: pixels / (b - t) };
}

export function measure(target, load, baseline) {
  const masks = {},
    overlap = {},
    problems = [];
  for (const view of views) {
    const current = (masks[view] = mask(load(view), view));
    if (!baseline) continue;
    const prior = baseline[view];
    let lost = 0;
    for (let k = 0; k < prior.bits.length; k++) if (prior.bits[k] && !current.bits[k]) lost++;
    const loss = lost / prior.count,
      growth = current.count / prior.count - 1;
    overlap[view] = { loss, growth };
    if (loss > camera.guard.maxLoss || growth > camera.guard.maxGrowth)
      problems.push(view + ' silhouette drift');
  }
  const sample = (r) => readBand(masks[r.view], r);
  const regions = target.regions.map(sample),
    guards = target.guards.map(sample);
  guards.forEach(({ view, pxPerRow }, i) => {
    const [lo, hi] = target.guards[i].range;
    if (pxPerRow < lo || pxPerRow > hi)
      problems.push(view + ' guard ' + i + ' outside ' + lo + '..' + hi);
  });
  const [a, b] = regions.map((r) => r.pxPerRow);
  const value = target.metric === 'minimum' ? Math.min(a, b) : a / b;
  const [lo, hi] = target.range;
  const error = Math.max(lo - value, 0, value - hi);
  return { masks, result: { regions, guards, overlap, value, error, problems } };
}
