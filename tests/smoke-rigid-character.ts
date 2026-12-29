import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import {
  createCharacterAssetTemplate,
  createRigidCharacterTemplate,
  createPackedCharacterBatch,
  getCharacterTemplateFootprint,
  type CharacterInstance,
} from '@voxkera/voxel-babylon';

const engine = new NullEngine();
const scene = new Scene(engine);
const recipe = JSON.parse(readFileSync('tests/fixtures/warden.json', 'utf8'));
const cell = (x: number, color: string) => ({ kind: 'box', min: [x, 7, 0], max: [x, 7, 0], color });
const add = (id: string, x: number, z = 0) =>
  recipe.parts.push({
    id,
    parent: 'shinL',
    pivot: [-1, 4, z],
    shapes: [cell(x, 'gold'), cell(x + 1, 'steel')],
  });
add('leaf', -7);
add('second', -9);
add('conflict', -6);
add('separate', -13, 1);
add('slot', -15);
recipe.sockets.push({ id: 'pin', part: 'slot', position: [-15, 7, 0] });
recipe.parts.push({ id: 'empty', parent: 'shinL', pivot: [-1, 4, 0], shapes: [] });
recipe.clips[0].tracks.push({ ...recipe.clips[0].tracks[0], part: 'shinR' });
const parsed = compileCharacterAsset(recipe);
assert.ok(parsed.ok);
const input = parsed.asset;
const original = structuredClone(input);
const clear = () => [
  scene.meshes.length,
  scene.transformNodes.length,
  scene.geometries.length,
  scene.materials.length,
  scene.multiMaterials.length,
];
const initial = clear();
const options = { origin: 'ground' as const, targetHeight: 3 };
const leaves = [
  'hips',
  'spine',
  'shinL',
  'shinR',
  'leaf',
  'second',
  'conflict',
  'slot',
  'empty',
  'separate',
];
const bad = { all: { alpha: 0.5 } };
assert.throws(() => createRigidCharacterTemplate(scene, input, ['missing']), /known/);
assert.throws(() => createRigidCharacterTemplate(scene, input, ['leaf', 'leaf']), /unique/);
assert.throws(() => createRigidCharacterTemplate(scene, input, leaves, { materials: bad }), /opaque/);
assert.deepEqual(clear(), initial);
const first = createCharacterAssetTemplate(scene, input, options);
const { template: second, report } = createRigidCharacterTemplate(scene, input, leaves, options);
assert.deepEqual(report.merged, [
  { part: 'leaf', owner: 'shinL' },
  { part: 'second', owner: 'shinL' },
]);
assert.deepEqual(Object.fromEntries(report.skipped.map((r) => [r.part, r.reason])), {
  hips: 'root',
  spine: 'branch',
  shinL: 'branch',
  shinR: 'animated',
  conflict: 'overlap',
  slot: 'socket',
  empty: 'empty',
  separate: 'pivot',
});
assert.deepEqual(input, original);
assert.equal(second.geometryCount, first.geometryCount - 2);
assert.deepEqual(second.metadata, first.metadata);
assert.deepEqual(getCharacterTemplateFootprint(second), getCharacterTemplateFootprint(first));
const a = first.instantiate(),
  b = second.instantiate();
assert.throws(() => second.setMaterialOverrides(bad), /opaque/);
assert.throws(() => second.instantiate({ materials: bad }), /opaque/);
assert.throws(() => b.setMaterialOverrides(bad), /opaque/);
assert.equal(second.liveInstances, 1);
assert.deepEqual([...a.parts.keys()], [...b.parts.keys()]);
// Full poses can still address every original part, including identity-only leaves.
b.applyPose([...b.parts.keys()].map((part) => ({ part, rotation: [0, 0, 0], translation: [0, 0, 0] })));
function triangles(rig: CharacterInstance) {
  const rows: string[] = [];
  for (const mesh of rig.root.getChildMeshes()) {
    const world = mesh.computeWorldMatrix(true).asArray();
    const indices = mesh.getIndices()!;
    const positions = mesh.getVerticesData('position')!,
      colors = mesh.getVerticesData('color')!,
      normals = mesh.getVerticesData('normal')!;
    for (const sub of mesh.subMeshes) {
      for (let i = sub.indexStart; i < sub.indexStart + sub.indexCount; i += 3) {
        const row = [sub.materialIndex, ...world];
        for (let j = i; j < i + 3; j++) {
          const v = indices[j]!;
          row.push(
            ...positions.slice(3 * v, 3 * v + 3),
            ...normals.slice(3 * v, 3 * v + 3),
            ...colors.slice(4 * v, 4 * v + 4),
          );
        }
        rows.push(row.join(','));
      }
    }
  }
  return rows.sort();
}
for (const clip of recipe.clips)
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    a.sampleClip(clip.id, clip.duration * t);
    b.sampleClip(clip.id, clip.duration * t);
    assert.deepEqual(triangles(b), triangles(a));
    for (const [id, node] of a.sockets)
      assert.deepEqual(
        b.sockets.get(id)!.computeWorldMatrix(true).asArray(),
        node.computeWorldMatrix(true).asArray(),
      );
  }
engine.getCaps().instancedArrays = true;
const shared = second.instantiateShared();
assert.equal(shared.meshes.length, second.geometryCount);
shared.dispose();
const batch = createPackedCharacterBatch(second, { capacity: 2 });
assert.ok(batch);
assert.equal(batch.meshes.length, second.geometryCount);
batch.dispose();
first.dispose();
second.dispose();
a.dispose();
b.dispose();
assert.deepEqual(clear(), initial);
// 44 × 64 isolated cubes would overflow a 16-bit group. The excess
// must stay in separate meshes without losing triangles.
const wide = structuredClone(recipe);
const extra = Array.from({ length: 44 }, (_, row) => ({
  id: 'tile' + row,
  parent: 'hips',
  pivot: [0, 9, 0],
  shapes: Array.from({ length: 64 }, (_, col) => {
    const point = [col * 2, 40 + row * 2, 0];
    return { kind: 'box', color: 'steel', min: point, max: point };
  }),
}));
wide.parts.push(...extra);
const large = compileCharacterAsset(wide);
assert.ok(large.ok);
const control = createCharacterAssetTemplate(scene, large.asset);
const joined = createRigidCharacterTemplate(
  scene,
  large.asset,
  extra.map((p) => p.id),
);
assert.equal(joined.report.merged.length, 42);
assert.deepEqual(
  joined.report.skipped.map((p) => p.reason),
  ['index-width', 'index-width'],
);
assert.deepEqual(getCharacterTemplateFootprint(control), getCharacterTemplateFootprint(joined.template));
joined.template.dispose();
control.dispose();
assert.deepEqual(clear(), initial);
scene.dispose();
engine.dispose();
console.log(
  'PASS rigid groups, vertices, normals, winding, palette, poses, sockets, transparency and teardown',
);
