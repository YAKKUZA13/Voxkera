import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHARACTER_LIMITS, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { compileDesign } from '../scripts/ai-native/design/compile.mjs';
import { compileWithDetail, detailSchema } from '../scripts/ai-native/design/v2/detail/index.mjs';

const read = (name) =>
  JSON.parse(readFileSync('skills/voxkera-assets/assets/design/detail/' + name + '.json'));
const base = read('harrier');
const saved = structuredClone(base);
const original = compileDesign(base);
const zero = { profile: 'rich', silhouette: 0, surface: 0, ornament: 0, materials: 0 };
assert.deepEqual(compileWithDetail(base, zero).recipe, original.recipe);
for (const bad of [
  {},
  { profile: 'ultra' },
  { profile: 'rich', ornament: 3 },
  { profile: 'rich', materials: -1 },
  { profile: 'rich', surface: 0.5 },
  { profile: 'rich', silhouette: true },
  { profile: 'rich', hook: () => {} },
  { profile: 'rich', budget: { meshingCells: 250001 } },
  { profile: 'rich', budget: { extra: 0 } },
])
  assert.equal(detailSchema.safeParse(bad).success, false);

function cells(recipe, id) {
  const out = new Map();
  for (const part of recipe.parts) {
    if (part.id !== id && !part.id.startsWith(id + '_')) continue;
    for (const { min, max, color } of part.shapes)
      for (let x = min[0]; x <= max[0]; x++)
        for (let y = min[1]; y <= max[1]; y++)
          for (let z = min[2]; z <= max[2]; z++) out.set([x, y, z].join(), color);
  }
  return out;
}
function verify({ recipe, report }) {
  const text = JSON.stringify(recipe) + '\n';
  const { cost } = report.detail.attempts.at(-1);
  assert.equal(cost.bytes, Buffer.byteLength(text));
  assert.ok(cost.bytes <= 1_000_000);
  assert.ok(loadCharacterRecipe(text).ok);
  assert.deepEqual(compileCharacterAssetText(text).asset.metrics, report.metrics);
  for (const key of ['quality', 'clips', 'sockets', 'budget'])
    assert.deepEqual(recipe[key], original.recipe[key]);
  for (const { part, position, id } of recipe.sockets) {
    assert.ok(cells(recipe, part).has(position.join()));
    if (id.endsWith('_grip')) {
      const gear = recipe.parts.find((p) => p.id === id.replace(/_grip$/, '_gear'));
      assert.equal(gear.parent, part);
      assert.deepEqual(gear.pivot, position);
      assert.ok(cells(recipe, gear.id).has(position.join()));
    }
  }
  assert.equal(recipe.clips.length, 8);
  assert.equal(
    recipe.clips.flatMap((c) => c.events ?? []).filter((e) => e.id === 'impact').length,
    4,
  );
  assert.equal(report.contacts.components, 1);
  assert.deepEqual(report.detail.inactive, []);
  for (const part of recipe.parts) assert.ok(part.shapes.length <= CHARACTER_LIMITS.shapesPerPart);
}

const profiles = ['readable', 'balanced', 'rich'].map((name) =>
  compileWithDetail(base, read(name)),
);
profiles.forEach(verify);
assert.ok(profiles[0].report.metrics.voxels < profiles[1].report.metrics.voxels);
assert.ok(profiles[1].report.metrics.voxels < profiles[2].report.metrics.voxels);
verify(compileWithDetail(base, read('manual')));
const axis = (name) => compileWithDetail(base, { ...zero, [name]: 2 }).recipe;
const materials = axis('materials');
assert.notDeepEqual(materials.palette, original.recipe.palette);
assert.deepEqual({ ...materials, palette: original.recipe.palette }, original.recipe);
const torso = cells(original.recipe, 'torso');
const inlay = cells(axis('ornament'), 'torso');
assert.deepEqual(new Set(inlay.keys()), new Set(torso.keys()));
assert.ok([...inlay].filter(([key, color]) => torso.get(key) !== color).length > 20);
const relief = cells(axis('surface'), 'torso');
assert.ok(relief.size > torso.size);
for (const [key, color] of torso) assert.equal(relief.get(key), color);
for (const key of relief.keys())
  if (!torso.has(key)) {
    const [x, y, z] = key.split(',').map(Number);
    assert.ok(y > base.coreY && z > 0 && relief.has([x, y, z - 1].join()));
  }
const crest = axis('silhouette');
assert.deepEqual(cells(crest, 'torso'), torso);
for (const side of ['a', 'b']) {
  const id = 'limb_plume_' + side + '_2';
  const before = cells(original.recipe, id),
    after = cells(crest, id);
  assert.ok(after.size > before.size);
  for (const [key, color] of before) assert.equal(after.get(key), color);
  assert.deepEqual(
    crest.parts.find((p) => p.id === id).pivot,
    original.recipe.parts.find((p) => p.id === id).pivot,
  );
}

let calls = 0;
function build(candidate, decorate) {
  calls++;
  return compileDesign(candidate, {
    decorate(ctx) {
      // A preceding library feature must survive every regeneration.
      if (ctx.id === 'torso') ctx.grid.dot(0, base.coreY, -5, 'flare');
      decorate(ctx);
    },
  });
}
const detail = read('tight');
const rolled = compileWithDetail(base, detail, build);
verify(rolled);
assert.equal(calls, 2);
assert.equal(rolled.report.detail.attempts[0].reduce, 'surface');
assert.equal(rolled.report.detail.attempts[0].reasons[0].key, 'voxels');
assert.deepEqual(rolled.report.detail.applied, {
  silhouette: 2,
  surface: 1,
  ornament: 2,
  materials: 2,
});
assert.equal(cells(rolled.recipe, 'torso').get('0,36,-5'), 'flare');
assert.deepEqual(cells(rolled.recipe, 'limb_plume_a_2'), cells(crest, 'limb_plume_a_2'));
const again = compileWithDetail(base, detail, build);
assert.deepEqual(again.recipe, rolled.recipe);
assert.deepEqual(again.report.detail, rolled.report.detail);
assert.deepEqual(detail, read('tight'));
assert.deepEqual(base, saved);
assert.throws(
  () =>
    compileWithDetail(base, {
      profile: 'rich',
      budget: { voxels: original.report.metrics.voxels },
    }),
  (e) => {
    const { attempts } = e.report.detail;
    assert.equal(attempts.length, 3);
    assert.ok(
      attempts.every((t) => t.levels.silhouette === 2 && t.reasons[0].actual > t.reasons[0].max),
    );
    return /budget exhausted/.test(e.message);
  },
);
assert.throws(
  () =>
    compileWithDetail(base, detail, () => {
      throw new Error('bad library input');
    }),
  /bad library input/,
);
// An actual engine rejection, before compileDesign can return an asset.
const large = compileWithDetail(
  {
    ...base,
    torso: [
      [20, 22, 18],
      [79, 22, 18],
    ],
  },
  { profile: 'rich' },
);
const first = large.report.detail.attempts[0];
assert.equal(first.reasons[0].code, 'MeshingBudget');
assert.equal(first.reduce, 'ornament');
assert.ok(first.partialCost.meshingCells > CHARACTER_LIMITS.meshingCells);
assert.ok(large.report.metrics.meshingCells <= CHARACTER_LIMITS.meshingCells);
assert.equal(large.report.detail.attempts.length, 2);
assert.match(large.report.detail.inactive[0], /silhouette/);
console.log(
  'PASS detail profiles, independent axes, grip, clips, injected retries, hard and soft budgets',
);
