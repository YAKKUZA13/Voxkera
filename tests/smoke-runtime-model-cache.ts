import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import {
  compileCharacterAsset,
  createCharacterAssetTemplate,
  createCharacterLodTemplate,
  createRigidCharacterTemplate,
  createRuntimeModelCache,
  createRuntimeModelPipeline,
  precompileRuntimeModel,
  RuntimeModelQuotaError,
  type CharacterTemplate,
  type RuntimeGeometry,
} from '@voxkera/voxel-babylon';

Object.assign(globalThis, {
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
  cancelAnimationFrame: clearTimeout,
});
const engine = new NullEngine();
const scene = new Scene(engine);
const camera = new FreeCamera('eye', new Vector3(0, 0, -2), scene);
camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
const recipe = JSON.parse(readFileSync('tests/fixtures/warden.json', 'utf8'));
recipe.parts.push({
  id: 'leaf',
  parent: 'shinL',
  pivot: [-1, 4, 0],
  shapes: [{ kind: 'box', min: [-10, 7, 0], max: [-9, 7, 0], color: 'gold' }],
});
const encode = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));
const bytes = encode(recipe);
const variant = encode({ ...recipe, id: 'other' });
const compiled = compileCharacterAsset(recipe);
assert(compiled.ok);
const output = compiled.asset;
const cap = 2 ** 20;
const resources = () =>
  [
    scene.meshes,
    scene.geometries,
    scene.textures,
    scene.materials,
    scene.multiMaterials,
    scene.transformNodes,
  ].map((a) => a.length);
const initial = resources();
assert.throws(() => createRuntimeModelCache({ maxBytes: 0 }), RangeError);
const cache = createRuntimeModelCache({ maxBytes: cap, maxEntries: 4 });
const pipe = createRuntimeModelPipeline(scene, {
  cache,
  workers: 1,
  maxModelBytes: cap,
  maxPreparedBytes: cap,
  frameBudgetMs: 2,
});
const idle = () => {
  for (const key of [
    'active',
    'waiting',
    'sourceBytes',
    'preparedBytes',
    'reservedBytes',
    'preparing',
    'preparedCount',
  ] as const)
    assert.equal(pipe.status()[key], 0, key);
  assert.deepEqual(resources(), initial);
};
function fingerprint(t: CharacterTemplate) {
  const rig = t.instantiate();
  try {
    const hash = createHash('sha256');
    for (const value of [220, 135, 72, 215]) {
      camera.orthoTop = camera.orthoRight = engine.getRenderHeight(true) / (2 * value);
      camera.orthoBottom = camera.orthoLeft = -camera.orthoTop;
      scene.onBeforeRenderObservable.notifyObservers(scene);
      for (const mesh of rig.root.getChildMeshes().filter((m) => m.isEnabled())) {
        hash.update(mesh.name);
        for (const key of ['position', 'normal', 'color'])
          hash.update(new Float32Array(mesh.getVerticesData(key)!));
        hash.update(new Uint32Array(mesh.getIndices()!));
        hash.update(
          JSON.stringify(mesh.subMeshes.map((s) => [s.indexStart, s.indexCount, s.materialIndex])),
        );
      }
      for (const clip of recipe.clips) {
        rig.sampleClip(clip.id, clip.duration / 2);
        for (const node of [...rig.parts.values(), ...rig.sockets.values()])
          hash.update(new Float32Array(node.computeWorldMatrix(true).asArray()));
      }
    }
    return hash.digest('hex');
  } finally {
    rig.dispose();
  }
}
const keys = new Set<string>();
for (const geometry of [undefined, { kind: 'lod' }, { kind: 'rigid', leaves: ['leaf'] }] as (
  | RuntimeGeometry
  | undefined
)[]) {
  const request = { geometry, template: { compactMaterials: true } };
  const direct =
    geometry?.kind === 'lod'
      ? createCharacterLodTemplate(scene, output, request.template).template
      : geometry
        ? createRigidCharacterTemplate(scene, output, geometry.leaves, request.template).template
        : createRigidCharacterTemplate(scene, output, [], request.template).template;
  const expected = fingerprint(direct);
  direct.dispose();
  const artifact = await precompileRuntimeModel(bytes, { geometry });
  keys.add(artifact.key);
  const duplicate = await precompileRuntimeModel(bytes, { geometry });
  assert.deepEqual(artifact, duplicate);
  const cold = await pipe.create(bytes, request);
  assert.equal(cold.timings.cache, 'miss');
  assert.equal(cold.timings.cacheKey, artifact.key);
  assert.equal(fingerprint(cold.template), expected);
  const live = cold.template.instantiate();
  const mutable = live.root.getChildMeshes()[0].getVerticesData('position')!;
  mutable[0] += 10;
  cold.template.dispose();
  const warm = await pipe.create(bytes, request);
  assert.equal(warm.timings.cache, 'hit');
  assert.equal(warm.timings.meshMs + warm.timings.compileMs + warm.timings.packMs, 0);
  assert.equal(fingerprint(warm.template), expected);
  cache.invalidate(artifact.key);
  assert.equal(fingerprint(warm.template), expected);
  warm.template.dispose();
  live.dispose();
  assert(await cache.restore(artifact.bytes, artifact.sha256));
  artifact.bytes.fill(0);
  const reloaded = await pipe.create(bytes, request);
  assert.equal(reloaded.timings.cache, 'hit');
  assert.equal(fingerprint(reloaded.template), expected);
  if (geometry?.kind === 'rigid') {
    assert.equal(reloaded.rigid?.merged.length, 1);
    assert.throws(() => reloaded.template.setMaterialOverrides({ all: { alpha: 0.5 } }), /opaque/);
  }
  reloaded.template.dispose();
  idle();
}
assert.equal(keys.size, 3);
const transparent = await pipe.create(bytes, {
  geometry: { kind: 'rigid', leaves: ['leaf'] },
  template: { compactMaterials: true, materials: { all: { alpha: 0.5 } } },
});
assert.equal(transparent.timings.cache, 'hit');
assert.deepEqual(transparent.rigid?.skipped, [{ part: 'leaf', reason: 'transparent' }]);
transparent.template.dispose();
await assert.rejects(
  pipe.create(bytes, {
    geometry: { kind: 'rigid', leaves: ['leaf'] },
    template: { materials: { all: { alpha: 0.5 } } },
  }),
  /opaque/,
);
idle();
const base = await precompileRuntimeModel(bytes);
await assert.rejects(
  pipe.create(bytes, { roles: { clips: ['absent'], sockets: [] } }),
  /Missing runtime clip/,
);
await assert.rejects(
  pipe.create(bytes, { roles: { clips: [], sockets: ['absent'] } }),
  /Missing runtime socket/,
);
const transfer = bytes.slice();
const promise = pipe.createTransferred(transfer.buffer, { template: { targetHeight: 4 } });
assert.equal(transfer.byteLength, 0);
const taller = await promise;
assert.equal(taller.timings.cache, 'hit');
assert.equal(taller.template.metadata.size[1], 4);
taller.template.dispose();
const other = await pipe.create(variant);
assert.notEqual(other.timings.cacheKey, base.key);
assert.equal(other.id, 'other');
other.template.dispose();
idle();
const small = createRuntimeModelPipeline(scene, { cache, maxModelBytes: 128 });
await assert.rejects(small.create(bytes), RuntimeModelQuotaError);
assert.equal(small.status().preparedBytes, 0);
small.dispose();
await assert.rejects(precompileRuntimeModel(bytes, { maxModelBytes: 100 }), RuntimeModelQuotaError);
await assert.rejects(precompileRuntimeModel(bytes, { maxSourceBytes: 1 }), RuntimeModelQuotaError);

cache.clear();
const sha = (v: Uint8Array) => createHash('sha256').update(v).digest('hex');
const damaged = base.bytes.slice();
damaged[damaged.length - 1] ^= 32;
assert.equal(await cache.restore(damaged, base.sha256), false);
const stale = base.bytes.slice();
const offset = Buffer.from(stale).indexOf('packet-1');
assert(offset > 0);
stale[offset + 7] = 50;
assert.equal(await cache.restore(stale, sha(stale)), false);
const truncated = base.bytes.slice(0, -4);
assert.equal(await cache.restore(truncated, sha(truncated)), false);
const badMeta = base.bytes.slice();
badMeta.fill(255, 0, 4);
assert.equal(await cache.restore(badMeta, sha(badMeta)), false);
assert.equal(cache.status().entries, 0);
const rebuilt = await pipe.create(bytes);
assert.equal(rebuilt.timings.cache, 'miss');
assert.equal(
  fingerprint(rebuilt.template),
  fingerprintAndDispose(createCharacterAssetTemplate(scene, output)),
);
function fingerprintAndDispose(t: CharacterTemplate) {
  try {
    return fingerprint(t);
  } finally {
    t.dispose();
  }
}
rebuilt.template.dispose();
const pending = cache.restore(base.bytes, base.sha256);
cache.clear();
assert.equal(await pending, false);
assert.equal(cache.status().pendingBytes, 0);
const inFlight = pipe.create(bytes);
cache.invalidate(base.key);
(await inFlight).template.dispose();
assert.equal(cache.status().entries, 0, 'old in-flight write after invalidation');
const abort = new AbortController();
const aborted = pipe.create(bytes, { signal: abort.signal });
abort.abort();
await assert.rejects(aborted, { name: 'AbortError' });
idle();

const limited = createRuntimeModelCache({ maxBytes: base.bytes.length - 1 });
assert.equal(await limited.restore(base.bytes, base.sha256), false);
const bypass = createRuntimeModelPipeline(scene, { cache: limited });
(await bypass.create(bytes)).template.dispose();
assert.equal(limited.status().skipped, 1);
assert.equal(limited.status().bytes, 0);
bypass.dispose();

const lru = createRuntimeModelCache({ maxBytes: cap, maxEntries: 2 });
const p = createRuntimeModelPipeline(scene, { cache: lru, workers: 1 });
for (const [src, state] of [
  [bytes, 'miss'],
  [variant, 'miss'],
  [bytes, 'hit'],
  [encode({ ...recipe, id: 'third' }), 'miss'],
  [bytes, 'hit'],
  [variant, 'miss'],
] as const) {
  const made = await p.create(src);
  assert.equal(made.timings.cache, state);
  made.template.dispose();
}
assert.equal(lru.status().evictions, 2);
p.dispose();
const tight = createRuntimeModelCache({ maxBytes: base.bytes.length });
const filling = tight.restore(base.bytes, base.sha256);
assert.equal(await tight.restore(base.bytes, base.sha256), false);
assert(await filling);
assert(tight.status().peakBytes <= base.bytes.length);
// A narrow byte quota evicts the oldest entry even with a spare entry slot.
const second = await precompileRuntimeModel(variant);
const evict = createRuntimeModelCache({
  maxBytes: Math.max(base.bytes.length, second.bytes.length),
  maxEntries: 10,
});
assert(await evict.restore(base.bytes, base.sha256));
assert(await evict.restore(second.bytes, second.sha256));
assert.equal(evict.status().entries, 1);
assert.equal(evict.status().evictions, 1);
assert.equal(evict.status().bytes, second.bytes.length);
const batch = await pipe.createBatch([
  { id: 'a', source: bytes },
  { id: 'b', source: bytes, dependsOn: ['a'] },
]);
assert.deepEqual(
  batch.map((b) => b.timings.cache),
  ['miss', 'hit'],
);
batch.forEach((item) => item.template.dispose());
idle();
// Invalidation and eviction cannot damage a packet already leased for upload.
const lease = await pipe.create(bytes, { template: { compactMaterials: true } });
const held = lease.template.instantiate();
cache.clear();
pipe.dispose();
held.sampleClip('stride', 0.3);
lease.template.dispose();
held.dispose();
idle();
scene.dispose();
engine.dispose();
console.log(
  'PASS runtime packet identity, LOD, rigid, roles, admission, LRU, corruption, cancellation and eviction',
);
