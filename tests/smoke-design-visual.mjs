import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, checkReport } from '../scripts/ai-native/design/v2/visual/evidence.mjs';
import { targetSchema, proposals, clips } from '../scripts/ai-native/design/v2/visual/pixels.mjs';
import { reviewDesign } from '../scripts/ai-native/design/v2/visual/index.mjs';
import { compileDesign } from '../scripts/ai-native/design/compile.mjs';

const read = (name) =>
  JSON.parse(readFileSync('skills/voxkera-assets/assets/design/' + name + '.json'));
const base = read('visual/moth'),
  plan = read('visual/moth.plan');
const target = targetSchema.parse(read('visual/moth.target'));
const snapshot = structuredClone(base);
const attempts = proposals(base, target, 12);
assert.deepEqual(
  attempts.map((a) => a.design.limbs[0].radius),
  [3, 4, 5],
);
assert.deepEqual(proposals(base, target, 25), []);
assert.deepEqual(
  proposals(base, target, 40).map((a) => a.edit.after),
  [1],
);
assert.throws(
  () => proposals(base, { ...target, edit: { limb: 'missing', steps: [1] } }, 10),
  /location/,
);
for (const steps of [[1, 2, 3, 4], [2, 2], [0], [2, 1], []]) {
  assert.throws(() => targetSchema.parse({ ...target, edit: { ...target.edit, steps } }));
}
assert.throws(() => targetSchema.parse({ ...target, source: '' }));
assert.throws(() => targetSchema.parse({ ...target, range: [5, 1] }));
assert.throws(() => targetSchema.parse({ ...target, minGain: 0 }));
assert.throws(() => targetSchema.parse({ ...target, metric: 'ratio' }));
const colossus = targetSchema.parse(read('visual/colossus'));
const other = read('colossus');
assert.equal(proposals(other, colossus, 1)[0].edit.after, other.torso[1][1] - 2);
assert.equal(proposals(other, colossus, 2)[0].edit.after, other.torso[1][1] + 2);
let calls = 0;
const compile = (d) => {
  calls++;
  return compileDesign(d);
};
const start = build(base, plan, compile);
assert.deepEqual(start.problems, []);
assert.equal(calls, 2);
const alt = build(attempts[0].design, plan, compile, start);
assert.notEqual(alt.stats.sha256, start.stats.sha256);
assert.equal(calls, 4);
assert.deepEqual(base, snapshot);
assert.throws(
  () =>
    build(base, plan, (d) => {
      d.limbs[0].radius++;
      return compileDesign(d);
    }),
  /changed its input/,
);
assert.deepEqual(base, snapshot);
assert.throws(() => build(base, plan, () => (calls++ % 2 ? start : alt)), /Nondeterministic/);
assert.throws(() => build(base, plan, () => ({ recipe: { id: 'x'.repeat(1000000) } })), /1 MB/);
assert.throws(() => build(base, plan, () => ({ recipe: {} })));
const noImpact = structuredClone(start.recipe);
noImpact.clips.find((c) => c.id === 'boss-ring').events = [];
assert.throws(() => build(base, plan, () => ({ recipe: noImpact })));
assert(build(base, { ...plan, gridHeight: [5, 10] }, compile).problems.includes('plan gridHeight'));
const report = {
  ok: true,
  file: 'fixture',
  id: base.id,
  sha256: start.stats.sha256,
  metrics: start.stats.metrics,
  shapes: start.stats.shapes,
  browser: 'fixture',
  preview: {
    size: [2, 3, 1],
    restFloor: 0,
    motion: Object.fromEntries(
      clips.map((id) => [id, { changedParts: 2, minFloorPct: 0, maxFloorPct: 1 }]),
    ),
  },
  combat: {
    revision: 'fixture',
    seed: 42,
    role: 'frost-warden',
    clip: 'boss-slam',
    poseDelta: 1,
    remaining: { instances: 0, meshes: 0, materials: 0, nodes: 0 },
    damage: [
      { kind: 'DamageDealt', sourceId: 'player', targetId: 'boss', tick: 20, amount: 1 },
      { kind: 'DamageDealt', sourceId: 'boss', targetId: 'player', tick: 96, amount: 1 },
    ],
  },
};
const check = (r) => checkReport(r, 'fixture', start, report);
assert.deepEqual(check(report), []);
for (const mutate of [
  (r) => (r.sha256 = 'wrong'),
  (r) => (r.ok = false),
  (r) => r.combat.damage.pop(),
  (r) => r.combat.remaining.meshes++,
  (r) => delete r.preview.motion.walk,
  (r) => (r.combat.poseDelta = 0),
]) {
  const r = structuredClone(report);
  mutate(r);
  assert.throws(() => check(r));
}
const r = structuredClone(report);
r.preview.motion['boss-slam'].minFloorPct = -0.001;
r.preview.motion.walk.changedParts--;
r.preview.size[1]++;
assert.deepEqual(check(r), [
  'framing changed',
  'walk lost movement',
  'boss-slam floor 0 -> -0.001',
]);
const tmp = mkdtempSync(join(tmpdir(), 'vox-visual-'));
try {
  const out = join(tmp, 'failure');
  const input = { base, target, plan, out, gameRoot: tmp };
  await assert.rejects(reviewDesign(input), /boss-asset-review/);
  assert(!existsSync(join(out, 'summary.json')));
  assert.equal(JSON.parse(readFileSync(join(out, 'failure.json'))).status, 'error');
  await assert.rejects(reviewDesign(input), /EEXIST/);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log('PASS visual targets, proposals, compiler, motion, game evidence and safe failure');
