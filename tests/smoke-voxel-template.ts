import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { createVoxelMeshTemplate, type Voxel, type VoxelMeshTemplate } from '@voxkera/voxel-babylon';

const engine = new NullEngine(), scene = new Scene(engine);
const voxel: Voxel = { x: 2, y: 4, z: -1, sx: 1, sy: 1, sz: 1, color: [.4, .3, .2] };
const counts = () => [scene.meshes.length, scene.geometries.length, scene.materials.length, scene.multiMaterials.length, scene.transformNodes.length];
try {
  const baseline = counts();
  for (let repeat = 0; repeat < 3; repeat++) {
    const template: VoxelMeshTemplate = createVoxelMeshTemplate(scene, [voxel], {
      name: 'family', normalize: false, tint: [.5, .7, 1], emissive: [.1, .2, .3], emissiveStrength: 2, alpha: .8,
    });
    const instances = Array.from({ length: 50 }, (_, index) => template.instantiate({ position: [index, 0, 0] }));
    assert.equal(template.liveInstances, 50);
    assert.equal(template.geometryCount, 1);
    assert.equal(template.voxelCount, 1);
    const a = instances[0]!, b = instances[1]!;
    assert.equal(a.mesh.geometry, b.mesh.geometry);
    assert.equal(a.mesh.material, b.mesh.material);
    assert.equal(a.mesh.isEnabled(), true);
    const material = a.mesh.material as StandardMaterial;
    assert.deepEqual(material.diffuseColor.asArray(), [.5, .7, 1]);
    assert.deepEqual(material.emissiveColor.asArray(), [.2, .4, .6]);
    assert.equal(material.alpha, .8);
    a.mesh.position.x = 25;
    assert.equal(b.mesh.position.x, 1);
    template.dispose();
    assert.equal(template.disposed, true);
    assert.throws(() => template.instantiate(), /disposed/);
    assert.ok(b.mesh.getTotalVertices() > 0, 'Template closing preserves live geometry');
    a.mesh.dispose();
    assert.equal(a.disposed, true);
    a.dispose();
    assert.equal(template.liveInstances, 49);
    for (const instance of instances.slice(1)) instance.dispose();
    template.dispose();
    assert.deepEqual(counts(), baseline, 'Shared geometry and materials release with the final instance');
  }

  const template = createVoxelMeshTemplate(scene, [voxel], { name: 'normalised' });
  const instance = template.instantiate({ position: [3, 6, 9], rotation: [0, Math.PI / 2, 0], scale: 2 });
  instance.mesh.computeWorldMatrix(true);
  const bounds = instance.mesh.getBoundingInfo().boundingBox;
  assert.ok(Math.abs(bounds.minimumWorld.y - 5) < 1e-6);
  assert.ok(Math.abs(bounds.maximumWorld.y - 7) < 1e-6);
  assert.ok(Math.abs(bounds.centerWorld.x - 3) < 1e-6);
  assert.ok(Math.abs(bounds.centerWorld.z - 9) < 1e-6);
  const beforeInvalid = counts();
  assert.throws(() => template.instantiate({ scale: NaN }));
  assert.throws(() => template.instantiate({ scale: 0 }));
  assert.throws(() => template.instantiate({ position: [Infinity, 0, 0] }));
  assert.deepEqual(counts(), beforeInvalid, 'Invalid instance options allocate nothing');
  assert.equal(template.liveInstances, 1);
  instance.dispose(); template.dispose();
  assert.deepEqual(counts(), baseline);

  const parent = new TransformNode('parent', scene);
  const parentTemplate = createVoxelMeshTemplate(scene, [voxel], { name: 'parented', normalize: false });
  const parented = parentTemplate.instantiate({ parent, scale: [1, 2, 3] });
  assert.equal(parented.mesh.parent, parent);
  parentTemplate.dispose(); parent.dispose();
  assert.equal(parented.disposed, true);
  assert.deepEqual(counts(), baseline, 'External parent disposal releases its instances');

  const empty = createVoxelMeshTemplate(scene, [], { name: 'empty' }), emptyInstance = empty.instantiate();
  assert.equal(emptyInstance.mesh.getTotalVertices(), 0, 'Empty data does not invent visible geometry');
  assert.equal(empty.geometryCount, 0);
  emptyInstance.dispose(); empty.dispose();
  assert.deepEqual(counts(), baseline);

  for (const invalid of [
    { ...voxel, x: NaN }, { ...voxel, x: .25 }, { ...voxel, x: Number.MAX_SAFE_INTEGER }, { ...voxel, sx: 2 },
    { ...voxel, material: -1 }, { ...voxel, color: [2, 0, 0] as [number, number, number] },
  ]) assert.throws(() => createVoxelMeshTemplate(scene, [invalid], { name: 'invalid' }));
  assert.throws(() => createVoxelMeshTemplate(scene, [voxel, { ...voxel, x: 1e6 }], { name: 'sparse', maxMeshingCells: 100 }), /maxMeshingCells/);
  assert.throws(() => createVoxelMeshTemplate(scene, [voxel, voxel], { name: 'budget', maxVoxels: 1 }), /maxVoxels/);
  assert.throws(() => createVoxelMeshTemplate(scene, [voxel], { name: 'options', alpha: 2 }));
  assert.throws(() => createVoxelMeshTemplate(scene, [voxel], { name: 'options', emissiveStrength: -1 }));
  assert.deepEqual(counts(), baseline, 'Invalid source and work budgets leave no partial renderer allocations');

  const inputs = [voxel];
  const snapshot = createVoxelMeshTemplate(scene, inputs, { name: 'snapshot' });
  inputs.length = 0;
  assert.equal(snapshot.voxelCount, 1, 'Template metrics snapshot the original input');
  snapshot.dispose();
  assert.deepEqual(counts(), baseline);

  const otherScene = new Scene(engine), otherParent = new TransformNode('foreign', otherScene);
  const foreign = createVoxelMeshTemplate(scene, [voxel], { name: 'foreign' });
  assert.throws(() => foreign.instantiate({ parent: otherParent }), /template scene/);
  foreign.dispose(); otherScene.dispose();
  assert.deepEqual(counts(), baseline);

  const lifetimeScene = new Scene(engine);
  const lifetimeTemplate = createVoxelMeshTemplate(lifetimeScene, [voxel], { name: 'scene' });
  const lifetimeInstance = lifetimeTemplate.instantiate();
  lifetimeScene.dispose();
  assert.equal(lifetimeTemplate.disposed, true);
  assert.equal(lifetimeTemplate.liveInstances, 0);
  assert.equal(lifetimeInstance.disposed, true);
  lifetimeTemplate.dispose(); lifetimeInstance.dispose();
  assert.throws(() => createVoxelMeshTemplate(lifetimeScene, [voxel], { name: 'closed-scene' }), /disposed scene/);
} finally { scene.dispose(); engine.dispose(); }
console.log('PASS static voxel templates: shared resources, transforms, deferred close, empty data, bounded work and disposal orders');
