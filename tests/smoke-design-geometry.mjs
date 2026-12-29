import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileCharacterAssetText, sampleCharacterClip } from '@voxkera/voxel-core';
import { loadCharacterRecipe, CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { inspectContacts } from '../skills/voxkera-assets/scripts/contacts.mjs';
import { compileDesign } from '../scripts/ai-native/design/compile.mjs';
import { compileGeometry, geometrySchema } from '../scripts/ai-native/design/v2/geometry/index.mjs';
import { paint } from '../scripts/ai-native/design/v2/geometry/profiles.mjs';

const read = (name) =>
  JSON.parse(readFileSync('skills/voxkera-assets/assets/design/geometry/' + name + '.json'));
const base = read('kite');
const requests = read('profiles');
const original = JSON.stringify([base, requests]);
const plain = compileDesign(base);
const visited = [];
const empty = compileGeometry(base, [], (ctx) => visited.push(ctx.id));
assert.deepEqual(
  visited,
  plain.report.costs.map((c) => c.id),
);
assert.equal(JSON.stringify(empty.recipe), JSON.stringify(plain.recipe));

const invalid = {
  scythe: { width: 2 },
  claw: { bend: 0 },
  pauldron: { rise: 0 },
  armor: { layers: 5, taper: 3 },
  wing: { feathers: 9 },
  chain: { thickness: 2 },
  skull: { jaw: 2.5 },
};
assert.deepEqual(
  requests.map((r) => r.kind),
  Object.keys(invalid),
);
for (const r of requests) {
  const parsed = geometrySchema.parse([r])[0];
  const cells = new Map();
  paint(parsed, (x, y, z, color) => cells.set([x, y, z].join(), { x, y, z, color }));
  const at = (x, y, z = 0) => cells.get([x, y, z].join())?.color;
  const voxels = [...cells.values()];
  assert.ok(at(0, 0, 0));
  assert.equal(inspectContacts({ root: { name: r.kind, voxels, children: [] } }).components, 1);
  switch (r.kind) {
    case 'scythe':
      assert.equal(voxels.filter((v) => v.y === 10 && v.z === 0).length, 7);
      assert.deepEqual(
        voxels.filter((v) => v.y === 20),
        [{ x: -2, y: 20, z: 0, color: 'edge' }],
      );
      assert.ok(at(7, 10) && !at(0, 10));
      break;
    case 'claw':
      assert.ok(at(0, -3) && !at(0, -11));
      assert.equal(at(5, -11), 'light');
      assert.equal(voxels.filter((v) => v.y === -11).length, 1);
      break;
    case 'pauldron':
      assert.ok(at(0, 5) && !at(6, 5) && at(6, 0));
      assert.equal(at(0, -3), 'edge');
      assert.ok(at(0, 0, 3) && !at(6, 0, 3));
      break;
    case 'armor':
      for (const y of [-4, -8]) {
        assert.equal(at(0, y, 3), 'edge');
        assert.ok(!at(0, y + 1, 3) && at(0, y + 1, 2));
      }
      assert.equal(at(0, -5, 2), 'shadow');
      assert.equal(at(9, -1, 3), 'edge');
      break;
    case 'wing': {
      const bottom = (x) => Math.min(...voxels.filter((v) => v.x === x).map((v) => v.y));
      assert.equal(at(25, 19), 'edge');
      for (let x = 5; x <= 25; x += 5) assert.ok(bottom(x) > bottom(x - 1));
      break;
    }
    case 'chain':
      for (let i = 0; i < 4; i++) {
        const y = -2 - i * 4;
        assert.ok(!at(0, y) && at(0, y + 2) && at(0, y - 2));
        assert.equal(Boolean(at(2, y)), i % 2 === 0);
        assert.equal(Boolean(at(0, y, 2)), i % 2 === 1);
      }
      break;
    case 'skull':
      for (const x of [-2, 2]) {
        assert.equal(at(x, 0), 'shadow');
        assert.ok(!at(x, 0, 2) && at(x, 3, 2));
      }
      assert.ok(at(0, -6, 2) && !at(1, -6, 2) && !at(0, -2, 2));
  }
  const one = compileGeometry(base, [r]);
  assert.equal(one.report.contacts.components, 1);
  assert.ok(one.report.metrics.voxels > plain.report.metrics.voxels);
  assert.throws(() => compileGeometry(base, [{ ...r, ...invalid[r.kind] }]), /\/geometry\/0\//);
  assert.equal(geometrySchema.safeParse([{ ...r, unknown: true }]).success, false);
}

const seen = new Map();
const full = compileGeometry(base, requests, (ctx) => seen.set(ctx.id, ctx.grid.snapshot()));
const text = JSON.stringify(full.recipe) + '\n';
assert.equal(text, JSON.stringify(compileGeometry(base, requests).recipe) + '\n');
assert.deepEqual([...seen.keys()], visited);
assert.equal(JSON.stringify([base, requests]), original);
assert.ok(loadCharacterRecipe(text).ok && Buffer.byteLength(text) <= 1_000_000);
const compiled = compileCharacterAssetText(text);
assert.ok(compiled.ok);
assert.deepEqual(compiled.asset.metrics, full.report.metrics);
for (const key of Object.keys(full.report.metrics))
  assert.ok(full.report.metrics[key] <= CHARACTER_LIMITS[key]);
assert.equal(full.report.contacts.components, 1);
assert.deepEqual(full.recipe.sockets, plain.recipe.sockets);
assert.deepEqual(full.recipe.clips, plain.recipe.clips);
assert.equal(full.recipe.clips.length, 8);
const attacks = full.recipe.clips.filter((c) => c.id.startsWith('boss-'));
assert.equal(attacks.length, 4);
for (const [side, sign] of [
  ['a', 1],
  ['b', -1],
]) {
  const owner = 'limb_a_' + side + '_2';
  const joint = full.recipe.parts.find((p) => p.id === owner);
  const tip = [sign * 22, 71, 3];
  assert.ok(seen.get(owner).some((c) => c.x === tip[0] && c.y === tip[1] && c.z === tip[2]));
  // The blade and wrist must share a transform, even across box batches.
  const batch = full.recipe.parts.find((p) =>
    p.shapes.some((s) => tip.every((v, i) => s.min[i] <= v && s.max[i] >= v)),
  );
  assert.ok(batch.id === owner || batch.parent === owner);
  assert.deepEqual(batch.pivot, joint.pivot);
  for (const clip of attacks) {
    assert.deepEqual(clip.events, [{ id: 'impact', time: 0.5 }]);
    const pose = sampleCharacterClip(clip, 0.5);
    assert.ok(pose.find((p) => p.part === owner).rotation.some((v) => v !== 0));
    if (batch.id !== owner) assert.ok(!pose.some((p) => p.part === batch.id));
  }
}
const [first] = requests;
for (const bad of [
  { accent: 'neon' },
  { pair: 'true' },
  { offset: [1, 2] },
  { reach: '10' },
  { part: 'limb_a_b_2' },
  { part: 'torso_1' },
  { offset: [0, 0, 0], part: 'helm' },
])
  assert.throws(() => compileGeometry(base, [{ ...first, ...bad }]), /\/geometry\/0/);
assert.throws(
  () => compileGeometry(base, [{ ...first, part: 'limb_absent_a_1' }]),
  /\/geometry\/0 .*missing joint/,
);
assert.throws(
  () => compileGeometry({ ...base, limbs: [{ ...base.limbs[0], pair: false }] }, [first]),
  /limb_a_b_2 .*missing joint/,
);
assert.throws(
  () => compileGeometry(base, [{ ...first, offset: [0, 100, 0] }]),
  /\/geometry\/0 .*misses original part/,
);
const tall = {
  ...base,
  limbs: [
    {
      ...base.limbs[0],
      path: [
        [7, 52, 0],
        [17, 190, 1],
        [24, 195, 3],
      ],
    },
  ],
};
assert.throws(
  () => compileGeometry(tall, [{ ...first, reach: 80 }]),
  /\/geometry\/0 .*outside character grid/,
);
assert.throws(
  () =>
    compileGeometry(base, [
      {
        kind: 'armor',
        part: 'torso',
        halfWidth: 32,
        layers: 8,
        step: 12,
        thickness: 8,
        face: 'back',
      },
      { kind: 'armor', part: 'torso', halfWidth: 32, layers: 8, step: 12, thickness: 8 },
    ]),
  /Voxel budget .*\/geometry\/1 armor @ torso/,
);
assert.throws(
  () =>
    compileGeometry(base, requests, () => {
      throw new Error('decorator failed');
    }),
  /^Error: decorator failed$/,
);
assert.equal(geometrySchema.safeParse(Array(33).fill(first)).success, false);
const wing = {
  kind: 'wing',
  part: 'torso',
  offset: [2, 0, 0],
  pair: true,
  span: 72,
  rise: 48,
  drop: 40,
  feathers: 9,
  thickness: 8,
};
assert.throws(
  () =>
    compileGeometry(base, [
      wing,
      { ...wing, part: 'helm' },
      { ...wing, part: 'robe' },
      { ...wing, part: 'limb_a_a_2', offset: [0, 0, 0] },
    ]),
  (error) => {
    const failure = JSON.parse(error.message);
    return (
      failure.issues[0].code === 'MeshingBudget' &&
      failure.cost.meshingCells > CHARACTER_LIMITS.meshingCells &&
      failure.geometry.includes('/geometry/3 wing @ limb_a_b_2')
    );
  },
);
console.log(
  'PASS geometry: 7 profiles, strict inputs, mirrored joints, attacks, budgets, V1 round trip',
);
