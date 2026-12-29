import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  compileCharacterAsset,
  createCharacterLodTemplate,
  createPackedCharacterBatch,
  sampleCharacterClip,
  createRuntimeModelPipeline,
  createRuntimeModelCache,
  precompileRuntimeModel,
  type PackedCharacterBatch,
  type PackedCharacterHandle,
} from '@voxkera/voxel-babylon';

Object.assign(globalThis, {
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
  cancelAnimationFrame: clearTimeout,
});
const engine = new NullEngine();
const scene = new Scene(engine);
const camera = new FreeCamera('eye', new Vector3(0, 0, -3), scene);
scene.activeCamera = camera;
const resources = () =>
  [
    scene.meshes,
    scene.geometries,
    scene.materials,
    scene.multiMaterials,
    scene.transformNodes,
    scene.textures,
  ].map((a) => a.length);
const baseline = resources();
const bytes = new Uint8Array(readFileSync('tests/fixtures/warden.json'));
const compiled = compileCharacterAsset(JSON.parse(new TextDecoder().decode(bytes)));
assert(compiled.ok);
const { asset } = compiled;
const options = { compactMaterials: true, origin: 'ground' as const, targetHeight: 2 };
const { template, report } = createCharacterLodTemplate(scene, asset, options);
assert.deepEqual(new Set(report.switches.map((s) => s.level)), new Set([1, 2]));
const highlight = { all: { tint: [1, 0.55, 0.55] as const } };
assert.equal(createPackedCharacterBatch(template, { capacity: 512 }), undefined);
const fallback = template.instantiateShared();
assert.equal(fallback.instanced, false);
fallback.dispose();
engine.getCaps().instancedArrays = true;
template.setMaterialOverrides({ all: { alpha: 0.5 } });
assert.equal(createPackedCharacterBatch(template, { capacity: 512 }), undefined);
template.setMaterialOverrides({});
const projected = createPackedCharacterBatch(template, {
  capacity: 512,
  bounds: 'affine',
  measureBounds: true,
  highlight,
})!;
const reference = createPackedCharacterBatch(template, {
  capacity: 512,
  bounds: 'corners',
  highlight,
})!;
const batches = [projected, reference];
const handles = Array.from({ length: 512 }, (_, i) => {
  const [a, b] = batches.map((batch) => batch.spawn(i % 8, 0, (i % 3) * 2.3, 0.2, 1));
  assert.equal(a, b);
  return a!;
});
assert.throws(() => projected.spawn(0, 0, 0), /full/);
assert.equal(projected.meshes.length, template.geometryCount * 2);
assert.equal(template.liveInstances, 1024);
const original = projected.meshes.map((m) => m.geometry);
const ordinary = template.instantiate();
const weapon = new TransformNode('weapon', scene);
const grip = new TransformNode('grip', scene);
grip.parent = weapon;
grip.position.set(0.4, 0.1, -0.2);
const detach = projected.attach(handles[0]!, 'weapon', weapon, 1.3, grip);
const target = Vector3.Zero();
const triangles = (batch: PackedCharacterBatch, handle: PackedCharacterHandle) => {
  let total = 0;
  const seen = new Set<string>();
  for (const mesh of batch.meshes) {
    assert.equal(mesh.isEnabled(), Boolean(mesh.thinInstanceCount));
    for (let row = 0; row < mesh.thinInstanceCount; row++)
      if (batch.resolvePick(mesh, row) === handle) {
        const id = mesh.name.split(':')[1]!;
        assert(!seen.has(id));
        seen.add(id);
        total += mesh.getTotalIndices() / 3;
      }
  }
  assert.equal(seen.size, template.geometryCount - report.switches.length);
  return total;
};
function check() {
  for (const batch of batches) batch.sync();
  ordinary.root.computeWorldMatrix(true);
  ordinary.lod.update(camera);
  assert.equal(triangles(projected, handles[0]!), report.triangles[ordinary.lod.level]);
  assert(projected.socketPosition(handles[0]!, 'weapon', target));
  assert(
    target
      .subtract(ordinary.sockets.get('weapon')!.computeWorldMatrix(true).getTranslation())
      .length() < 1e-5,
  );
  weapon.computeWorldMatrix(true);
  assert(target.subtract(grip.computeWorldMatrix(true).getTranslation()).length() < 1e-5);
  for (const [i, mesh] of projected.meshes.entries()) {
    assert.equal(mesh.geometry, original[i]);
    const other = reference.meshes[i]!;
    assert.equal(mesh.thinInstanceCount, other.thinInstanceCount);
    if (mesh.thinInstanceCount) {
      const a = mesh.getBoundingInfo().boundingBox,
        b = other.getBoundingInfo().boundingBox;
      assert(a.minimum.subtract(b.minimum).length() < 1e-8);
      assert(a.maximum.subtract(b.maximum).length() < 1e-8);
      const matrices = mesh.thinInstanceGetWorldMatrices();
      assert.equal(matrices.length, mesh.thinInstanceCount);
      for (let row = 0; row < matrices.length; row++) {
        const h = projected.resolvePick(mesh, row)!;
        assert.equal(reference.resolvePick(other, row), h);
        if (h !== handles[0]) continue;
        const id = mesh.name.split(':')[1];
        const m = ordinary.root
          .getChildMeshes()
          .find((m) => m.parent?.name === id && m.isEnabled())!;
        assert(m && m.computeWorldMatrix(true).equalsWithEpsilon(matrices[row]!, 1e-5));
        assert.equal(m.getTotalIndices(), mesh.getTotalIndices());
      }
    }
  }
}
ordinary.root.rotation.y = 0.2;
check();
assert.deepEqual(
  handles.slice(0, 3).map((h) => triangles(projected, h)),
  report.triangles,
);
const before = projected.stats().uploadedBytes;
check();
assert.equal(projected.stats().uploadedBytes, before);
for (const batch of batches) batch.setHighlighted(handles[0]!, true);
check();
assert(projected.stats().uploadedBytes - before <= 2 * 64 * asset.recipe.parts.length);
for (let i = 0; i < 12; i++) {
  const pose = sampleCharacterClip(asset.recipe.clips[i % asset.recipe.clips.length]!, 0.137 * i);
  const x = i === 6 ? 700 : i,
    z = (i % 3) * 9,
    size = 0.7 + i * 0.15;
  ordinary.applyPose(pose);
  ordinary.root.position.set(x, 0, z);
  ordinary.root.rotation.y = i * 0.35;
  ordinary.root.scaling.setAll(size);
  for (const batch of batches) {
    batch.applyPose(handles[0]!, pose);
    batch.place(handles[0]!, x, 0, z, i * 0.35, size);
    batch.setHighlighted(handles[0]!, !!(i % 2));
    batch.setHighlighted(handles[27]!, !(i % 3));
  }
  check();
}
camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
for (const [pixels, level] of [
  [240, 0],
  [184, 0],
  [177, 1],
  [90, 1],
  [82, 2],
  [100, 2],
  [111, 1],
  [205, 0],
] as const) {
  camera.orthoTop = (engine.getRenderHeight(true) * ordinary.root.scaling.y) / pixels;
  camera.orthoBottom = -camera.orthoTop;
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(ordinary.lod.level, level);
  assert.equal(triangles(projected, handles[0]!), report.triangles[level]);
}
assert(projected.boundsStats()!.boundsUpdates > projected.boundsStats()!.cornerScans);
detach();
projected.release(handles[0]!);
assert(!weapon.isDisposed());
weapon.dispose();
camera.orthoTop = engine.getRenderHeight(true) / 185;
camera.orthoBottom = -camera.orthoTop;
const fresh = projected.spawn(0, 0, 0);
assert.notEqual(fresh, handles[0]);
assert.throws(() => projected.setHighlighted(handles[0]!, true), /Stale/);
const child = new TransformNode('attached', scene);
projected.attach(fresh, 'weapon', child);
projected.sync();
assert.equal(triangles(projected, fresh), report.triangles[1]);
template.dispose();
ordinary.dispose();
for (const batch of batches) {
  batch.dispose();
  batch.dispose();
}
assert(child.isDisposed());
assert.equal(template.liveInstances, 0);
assert.deepEqual(resources(), baseline);

// A restored packet and a direct template must support the same public batch API.
const geometry = { kind: 'lod' as const };
const packet = await precompileRuntimeModel(bytes, { geometry });
const cache = createRuntimeModelCache({ maxBytes: 8 << 20 });
assert(await cache.restore(packet.bytes, packet.sha256));
const pipeline = createRuntimeModelPipeline(scene, { cache });
const restored = await pipeline.create(bytes, { geometry, template: options });
assert.equal(restored.timings.cache, 'hit');
const single = createPackedCharacterBatch(restored.template, { capacity: 1 })!;
const id = single.spawn(0, 0, 0);
single.setHighlighted(id, true); // No highlight material. LOD groups must not act as tint groups.
single.sync();
assert.equal(triangles(single, id), report.triangles[1]);
pipeline.dispose();
restored.template.dispose();
scene.dispose();
assert.equal(single.liveCount, 0);
assert.equal(restored.template.liveInstances, 0);
engine.dispose();
console.log(
  'PASS packed LOD selection, hysteresis, sparse tint, poses, equipment, bounds, cache and teardown',
);
