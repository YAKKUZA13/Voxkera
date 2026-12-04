import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { collectRigMeshes, createCharacterAssetTemplate } from '@voxkera/voxel-babylon';

if (!globalThis.gc) throw new Error('Run with node --expose-gc');

const engine = new NullEngine(), scene = new Scene(engine);
const originalClone = globalThis.structuredClone;
try {
  const compiled = compileCharacterAsset(JSON.parse(await readFile(new URL('../examples/asset-game/public/assets/studio-owl.json', import.meta.url), 'utf8')));
  assert.ok(compiled.ok);
  const refs = [new WeakRef(compiled.asset.recipe.parts[0].shapes), new WeakRef(compiled.asset.character.root)];
  const sourceVoxels = compiled.asset.metrics.voxels;
  globalThis.structuredClone = (...args) => {
    const snapshot = originalClone(...args);
    if (snapshot.character) refs.push(new WeakRef(snapshot.character.root));
    if (snapshot.recipe?.parts[0]?.shapes) refs.push(new WeakRef(snapshot.recipe.parts[0].shapes));
    return snapshot;
  };
  const template = createCharacterAssetTemplate(scene, compiled.asset);
  // The const wrapper stays in this async frame, so sever its only source reference.
  compiled.asset = undefined;
  const actor = template.instantiate();
  for (let attempt = 0; attempt < 5; attempt++) {
    await setImmediate();
    globalThis.gc();
  }
  const retainedSources = refs.filter(ref => ref.deref() !== undefined).length;
  assert.equal(retainedSources, 0, 'Live templates and actors must let source shapes and decoded voxels go');
  actor.sampleClip('scan', .2);
  template.dispose();
  assert.ok(collectRigMeshes(actor.root).every(mesh => mesh.geometry));
  actor.dispose();
  const released = { meshes: scene.meshes.length, geometries: scene.geometries.length,
    materials: scene.materials.length, nodes: scene.transformNodes.length };
  assert.deepEqual(released, { meshes: 0, geometries: 0, materials: 0, nodes: 0 });
  console.log(JSON.stringify({ sourceVoxels, retainedSources, released }));
} finally {
  globalThis.structuredClone = originalClone;
  scene.dispose();
  engine.dispose();
}
