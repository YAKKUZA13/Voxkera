import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { blendCharacterPoses, compileCharacterAsset, type CharacterPartPose } from '@voxkera/voxel-core';
import { collectRigMeshes, createCharacterAssetTemplate, type CharacterInstance, type CharacterTemplateOptions } from '@voxkera/voxel-babylon';

const recipe = JSON.parse(readFileSync('tests/fixtures/warden.json', 'utf8'));
recipe.palette[0].surface = { emissive: [.2, .3, .4], emissiveStrength: 2 };
const compiled = compileCharacterAsset(recipe); assert.ok(compiled.ok);
const asset = compiled.asset;
const engine = new NullEngine(), scene = new Scene(engine);
const counts = () => [scene.meshes.length, scene.geometries.length, scene.materials.length, scene.multiMaterials.length, scene.transformNodes.length];
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
function geometryBounds(instance: CharacterInstance): {min: number[]; max: number[]} {
  instance.root.computeWorldMatrix(true);
  instance.root.getDescendants(false).forEach(node => node.computeWorldMatrix(true));
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const mesh of collectRigMeshes(instance.root)) {
    mesh.computeWorldMatrix(true);
    const box = mesh.getBoundingInfo().boundingBox;
    box.minimumWorld.asArray().forEach((v, i) => { min[i] = Math.min(min[i]!, v); });
    box.maximumWorld.asArray().forEach((v, i) => { max[i] = Math.max(max[i]!, v); });
  }
  return { min, max };
}
function surface(instance: CharacterInstance, index = 0): StandardMaterial {
  return (collectRigMeshes(instance.root)[0]!.material as MultiMaterial).subMaterials[index] as StandardMaterial;
}
try {
  const baseline = counts();
  const modes: CharacterTemplateOptions[] = [
    {}, { targetHeight: 3, origin: 'ground' }, { unitsPerVoxel: .25, origin: 'source' },
    ...(['height', 'none'] as const).flatMap(normalization => (['center', 'ground', 'source'] as const).map(origin => ({normalization, origin}))),
  ];
  for (const options of modes) {
    const template = createCharacterAssetTemplate(scene, asset, options);
    const instance = template.instantiate(), box = geometryBounds(instance), metadata = instance.metadata;
    assert.equal(metadata, template.metadata);
    for (let axis = 0; axis < 3; axis++) {
      close(box.min[axis]!, metadata.localBounds.min[axis]!);
      close(box.max[axis]!, metadata.localBounds.max[axis]!);
      close(box.max[axis]! - box.min[axis]!, metadata.size[axis]!);
    }
    if (options.origin === 'ground') { close(metadata.ground[1], 0); close(box.min[1]!, 0); }
    if (options.origin === 'source') for (let axis = 0; axis < 3; axis++) close(box.min[axis]!, metadata.sourceBounds.min[axis]! * metadata.unitsPerVoxel);
    if (!options.origin || options.origin === 'center') close((box.min[1]! + box.max[1]!) / 2, 0);
    if (options.targetHeight) close(metadata.size[1], options.targetHeight);
    if (options.unitsPerVoxel) close(metadata.unitsPerVoxel, options.unitsPerVoxel);
    assert.ok(Object.isFrozen(metadata) && Object.isFrozen(metadata.localBounds) && Object.isFrozen(metadata.localBounds.min));
    assert.throws(() => { (metadata.ground as unknown as number[])[1] = 99; });
    instance.root.position.set(5, 7, 9); instance.root.scaling.setAll(2);
    const moved = geometryBounds(instance);
    close(moved.min[1]!, metadata.localBounds.min[1] * 2 + 7);
    instance.dispose(); template.dispose(); assert.deepEqual(counts(), baseline);
  }
  for (const options of [
    { unitsPerVoxel: 0 }, { unitsPerVoxel: NaN }, { targetHeight: Infinity },
    { targetHeight: 2, unitsPerVoxel: 1 }, { targetHeight: 2, normalization: 'none' },
    { unitsPerVoxel: 1, normalization: 'height' }, { origin: 'invalid' }, { normalization: 'invalid' },
    { materials: { palette: { missing: { tint: [1, 0, 0] } } } },
  ]) {
    assert.throws(() => createCharacterAssetTemplate(scene, asset, options as CharacterTemplateOptions));
    assert.deepEqual(counts(), baseline, 'Invalid options must allocate nothing');
  }

  const template = createCharacterAssetTemplate(scene, asset), a = template.instantiate(), b = template.instantiate();
  assert.equal(surface(a), surface(b));
  assert.deepEqual(surface(a).emissiveColor.asArray(), [.4, .6, .8], 'Authored emission survives by default');
  template.setMaterialOverrides({ all: { emissive: [.1, .2, .3], useEmissiveAsIllumination: false } });
  assert.deepEqual(surface(a).emissiveColor.asArray(), [.1, .2, .3]);
  assert.equal(surface(a).useEmissiveAsIllumination, false);
  const sharedMaterial = surface(a), sharedCount = counts();
  a.setMaterialOverrides({ all: { tint: [1, .2, .1], alpha: .5 } });
  assert.notEqual(surface(a), sharedMaterial); assert.equal(surface(b), sharedMaterial);
  assert.equal(collectRigMeshes(a.root)[0]!.geometry, collectRigMeshes(b.root)[0]!.geometry);
  assert.deepEqual(surface(a).diffuseColor.asArray(), [1, .2, .1]);
  assert.deepEqual(surface(b).diffuseColor.asArray(), [1, 1, 1]);
  assert.equal(surface(a).alpha, .5);
  const ownedMaterial = surface(a), ownedCount = counts();
  a.setMaterialOverrides({all:{tint:[.8,.3,.2]}});
  assert.equal(surface(a),ownedMaterial,'Updating an owned tint does not allocate another material family');
  assert.deepEqual(counts(),ownedCount);
  a.setMaterialOverrides({ all: { tint: [1, .2, .1], alpha: .5 } });
  assert.throws(() => a.setMaterialOverrides({ palette: { missing: { alpha: .2 } } }));
  assert.throws(() => a.setMaterialOverrides({ all: { tint: [1, NaN, 1] } }));
  assert.throws(() => template.setMaterialOverrides({ all: { emissiveStrength: -1 } }));
  assert.equal(surface(a), ownedMaterial); assert.deepEqual(counts(), ownedCount);
  template.setMaterialOverrides({});
  assert.deepEqual(surface(b).emissiveColor.asArray(), [.4, .6, .8]);
  assert.deepEqual(surface(a).emissiveColor.asArray(), [.1, .2, .3], 'Owned materials stay isolated from later shared edits');
  a.clearMaterialOverrides(); assert.equal(surface(a), surface(b)); assert.deepEqual(counts(), sharedCount);
  template.setMaterialOverrides({palette:{[template.paletteIds[0]!]:{tint:[1,0,0]}}});
  a.setMaterialOverrides({all:{tint:[0,1,0]}});
  assert.deepEqual(surface(a).diffuseColor.asArray(),[0,1,0],'Instance all overrides template-specific palette settings');
  a.clearMaterialOverrides(); template.setMaterialOverrides({});
  const c = template.instantiate({ materials: { all: { tint: [.3, .4, .5] } } });
  assert.notEqual(surface(c), surface(a));
  template.dispose(); assert.throws(() => template.setMaterialOverrides({})); assert.throws(() => template.instantiate());
  a.dispose(); b.dispose(); assert.ok(collectRigMeshes(c.root)[0]!.getTotalVertices() > 0);
  c.setMaterialOverrides({ all: { alpha: .3 } });
  c.dispose(); assert.throws(() => c.setMaterialOverrides({})); assert.throws(() => c.applyPose([]));
  assert.deepEqual(counts(), baseline);

  const posed = createCharacterAssetTemplate(scene, asset), instance = posed.instantiate();
  const pose: CharacterPartPose[] = [{ part: 'head', rotation: [.1, .2, .3], translation: [1, 2, 3] }];
  const rest = instance.parts.get('head')!.position.clone();
  instance.applyPose(pose); assert.deepEqual(instance.parts.get('head')!.rotation.asArray(), [.1, .2, .3]);
  const previous = instance.parts.get('head')!.position.clone();
  for (const invalid of [
    [...pose, {part: 'missing', rotation:[0,0,0], translation:[0,0,0]}], [...pose, ...pose],
    [{part:'head', rotation:[Infinity,0,0], translation:[0,0,0]}],
  ]) {
    assert.throws(() => instance.applyPose(invalid as CharacterPartPose[]));
    assert.ok(instance.parts.get('head')!.position.equals(previous), 'Invalid pose rejection must be atomic');
  }
  instance.applyPose([]); assert.ok(instance.parts.get('head')!.position.equals(rest));
  assert.deepEqual(instance.parts.get('head')!.rotation.asArray(), [0, 0, 0]);
  instance.dispose(); posed.dispose(); assert.deepEqual(counts(), baseline);

  // Scene teardown closes live families, including isolated materials.
  const duringSceneClose = createCharacterAssetTemplate(scene, asset);
  duringSceneClose.instantiate({materials:{all:{tint:[.2,.3,.4]}}});
  scene.dispose(); assert.equal(duringSceneClose.liveInstances, 0); assert.throws(() => duringSceneClose.instantiate());
} finally { scene.dispose(); engine.dispose(); }

const base: CharacterPartPose[] = [
  { part: 'leg', rotation: [1, 2, 3], translation: [1, 0, 0] },
  { part: 'arm', rotation: [0, 0, 0], translation: [0, 0, 0] },
];
const overlay: CharacterPartPose[] = [
  { part: 'leg', rotation: [9, 9, 9], translation: [9, 9, 9] },
  { part: 'arm', rotation: [2, 4, 6], translation: [0, 2, 0] },
];
const before = JSON.stringify({base,overlay});
const mix = blendCharacterPoses(base, overlay, {weight:.5,mask:['arm']});
assert.deepEqual(mix[0], base[0]); assert.deepEqual(mix[1]!.rotation, [1,2,3]); assert.deepEqual(mix[1]!.translation,[0,1,0]);
mix[0]!.rotation[0] = 10; assert.equal(JSON.stringify({base,overlay}), before);
assert.deepEqual(blendCharacterPoses(base, overlay.slice(1))[0], base[0]);
assert.deepEqual(blendCharacterPoses(base, overlay,{weight:0}),base);
assert.deepEqual(blendCharacterPoses(base, overlay,{mask:[]}),base);
for (const options of [{weight:NaN},{weight:2},{mask:['missing']},{mask:['arm','arm']}]) assert.throws(()=>blendCharacterPoses(base,overlay,options));
assert.throws(()=>blendCharacterPoses([...base,base[0]!],overlay));
assert.throws(()=>blendCharacterPoses(base,[{part:'arm',rotation:[NaN,0,0],translation:[0,0,0]}]));
assert.deepEqual(blendCharacterPoses([],overlay.slice(1),{weight:.5})[0]!.rotation,[1,2,3]);
const huge = (value: number): CharacterPartPose[] => [{part:'arm',rotation:[value,0,0],translation:[0,0,0]}];
assert.equal(blendCharacterPoses(huge(Number.MAX_VALUE),huge(-Number.MAX_VALUE),{weight:.5})[0]!.rotation[0],0,'Finite convex blending avoids overflow in the subtraction');
console.log('PASS character API: explicit bounds/ground/units, legacy placement, shared and isolated materials, atomic pose application, masked immutable blending and disposal');
