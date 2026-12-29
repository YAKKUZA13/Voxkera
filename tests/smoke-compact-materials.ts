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
  type CharacterMaterialOverrides,
} from '@voxkera/voxel-babylon';

const engine = new NullEngine();
const scene = new Scene(engine);
const recipe = JSON.parse(readFileSync('tests/fixtures/warden.json', 'utf8'));
const compile = (r = recipe) => {
  const result = compileCharacterAsset(r);
  assert.ok(result.ok, result.ok ? undefined : JSON.stringify(result.errors));
  return result.asset;
};
const asset = compile();
const count = () =>
  [
    scene.meshes,
    scene.materials,
    scene.multiMaterials,
    scene.textures,
    scene.geometries,
    scene.transformNodes,
  ].map((list) => list.length);
const start = count();
const opts = { compactMaterials: true };
const plain = createCharacterAssetTemplate(scene, asset);
const raw = plain.instantiate();
const { template, report } = createRigidCharacterTemplate(scene, asset, [], opts);
const a = template.instantiate(),
  b = template.instantiate();
const ranges = (rig: CharacterInstance) =>
  rig.root.getChildMeshes().reduce((n, m) => n + m.subMeshes.length, 0);
assert.equal(report.materials?.originalRanges, ranges(raw));
assert.equal(report.materials?.compactRanges, ranges(a));
assert(ranges(a) < ranges(raw));
assert.equal(report.materials?.paletteBytes, 0);
assert.deepEqual(getCharacterTemplateFootprint(plain), getCharacterTemplateFootprint(template));
const compact = ranges(a);
const geometry = (rig: CharacterInstance) =>
  rig.root
    .getChildMeshes()
    .map((m) => [
      m.computeWorldMatrix(true).asArray(),
      m.getIndices(),
      m.getVerticesData('normal'),
      m.getVerticesData('color'),
      m.getVerticesData('position'),
    ]);
for (const clip of asset.recipe.clips)
  for (const at of [0, 0.5, 1]) {
    raw.sampleClip(clip.id, clip.duration * at);
    a.sampleClip(clip.id, clip.duration * at);
    assert.deepEqual(geometry(a), geometry(raw));
  }
const tint: CharacterMaterialOverrides = { all: { tint: [1, 0.55, 0.55] } };
const isolate: CharacterMaterialOverrides = { palette: { gold: { tint: [0, 0.3, 0.8] } } };
for (const override of [
  isolate,
  { palette: { steel: { useEmissiveAsIllumination: false } } },
  { palette: { gold: { emissive: [1, 0, 0] as [number, number, number], emissiveStrength: 4 } } },
  { all: { alpha: 0.5 } },
]) {
  a.setMaterialOverrides(override);
  assert.equal(ranges(a), ranges(raw));
  assert.equal(ranges(b), compact);
  a.setMaterialOverrides(tint);
  assert.equal(ranges(a), compact);
  a.clearMaterialOverrides();
}
a.setMaterialOverrides(isolate);
template.setMaterialOverrides(tint);
assert.equal(ranges(a), ranges(raw));
assert.equal(ranges(b), compact);
template.setMaterialOverrides(isolate);
a.clearMaterialOverrides();
assert.equal(ranges(a), ranges(raw));
assert.equal(ranges(b), ranges(raw));
const c = template.instantiate({ materials: tint });
assert.equal(ranges(c), compact);
engine.getCaps().instancedArrays = true;
const shared = template.instantiateShared();
const batch = createPackedCharacterBatch(template, { capacity: 2, highlight: tint });
assert(batch && shared.instanced);
const sum = (list: typeof shared.meshes) => list.reduce((n, m) => n + m.subMeshes.length, 0);
assert.equal(sum(shared.meshes), ranges(raw));
assert.equal(sum(batch.meshes), ranges(raw) + compact);
template.setMaterialOverrides({});
assert.equal(sum(shared.meshes), compact);
assert.equal(sum(batch.meshes), 2 * compact);
assert.equal(ranges(b), compact);
assert.throws(() => template.setMaterialOverrides({ all: { alpha: 0.3 } }), /transparency/);
template.dispose();
batch.dispose();
shared.dispose();
for (const instance of [a, b, c, raw]) instance.dispose();
plain.dispose();
assert.deepEqual(count(), start);

// Unsupported texture backend and differing specular constants stay split.
for (const prop of ['specular', 'emissive']) {
  const control = structuredClone(recipe);
  control.palette.forEach(
    (entry: any, i: number) =>
      (entry.surface = {
        specular: [0.1, 0.1, 0.1],
        emissive: [0, 0, 0],
        emissiveStrength: 0,
        [prop]: [0.1 * i, 0.2, 0.3],
        ...(prop === 'emissive' ? { emissiveStrength: 2 } : {}),
      }),
  );
  const noGain = createRigidCharacterTemplate(scene, compile(control), [], opts);
  const metrics = noGain.report.materials!;
  assert.equal(metrics.compactRanges, metrics.originalRanges);
  assert.equal(metrics.uvBytes + metrics.paletteBytes, 0);
  noGain.template.dispose();
}
const withLeaf = structuredClone(recipe);
withLeaf.parts.push({
  id: 'leaf',
  parent: 'hips',
  pivot: [0, 9, 0],
  shapes: [{ kind: 'box', min: [8, 8, 0], max: [8, 8, 0], color: 'gold' }],
});
const transparent = createRigidCharacterTemplate(scene, compile(withLeaf), ['leaf'], {
  ...opts,
  materials: { all: { alpha: 0.4 } },
});
assert.deepEqual(transparent.report.skipped, [{ part: 'leaf', reason: 'transparent' }]);
assert.equal(transparent.report.materials?.originalRanges, transparent.report.materials?.compactRanges);
transparent.template.dispose();
assert.deepEqual(count(), start);
scene.dispose();
engine.dispose();
console.log(
  'PASS material compaction, poses, overrides, transparency, unsupported lookup, packed and native fallback',
);
