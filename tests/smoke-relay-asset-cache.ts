import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import type { CharacterTemplate } from '@voxkera/voxel-babylon';
import { createAssetFamilies } from '../examples/asset-game/src/asset-family.js';

const engine = new NullEngine(), scene = new Scene(engine);
const originalDigest = crypto.subtle.digest;
// Keep both digests in the same event-loop turn to make the joined-build checks deterministic.
crypto.subtle.digest = async (_algorithm, bytes) =>
  Uint8Array.from(createHash('sha256').update(bytes as Uint8Array).digest()).buffer;

const raw = await readFile(new URL('../examples/asset-game/public/assets/studio-owl.json', import.meta.url));
const hash = createHash('sha256').update(raw).digest('hex');
const roles = { clips: ['scan', 'flap', 'alert'], sockets: ['chest-effect'] };
const signal = new AbortController().signal;
const retired: CharacterTemplate[] = [];
const retire = (template: CharacterTemplate) => retired.push(template);
const flush = () => { for (const template of retired.splice(0)) template.dispose(); };
const edited = (component: number) => {
  const recipe = JSON.parse(raw.toString('utf8'));
  recipe.palette[0].color[0] = component;
  return new TextEncoder().encode(JSON.stringify(recipe));
};

try {
  const cache = createAssetFamilies(scene, retire);
  const cancelFirst = new AbortController();
  const cancelled = cache.acquire(raw, roles, cancelFirst.signal);
  const surviving = cache.acquire(raw, roles, signal, phase => {
    if (phase === 'cache-joined') cancelFirst.abort();
  }, hash);
  await assert.rejects(cancelled, { name: 'AbortError' });
  const keeper = await surviving;
  assert.equal(cache.stats().builds, 1);
  assert.equal(cache.stats().joined, 1);
  assert.equal(cache.stats().aborted, 0);

  await assert.rejects(cache.acquire(raw, roles, signal, undefined, '0'.repeat(64)), /SHA-256 mismatch/);
  await assert.rejects(cache.acquire(raw, { ...roles, sockets: ['missing'] }, signal), /needs point 'missing'/);
  const retry = await cache.acquire(raw, roles, signal);
  assert.equal(retry.template, keeper.template);
  retry.release();
  const cancelLast = new AbortController();
  await assert.rejects(cache.acquire(edited(.2), roles, cancelLast.signal, phase => {
    if (phase === 'hashed') queueMicrotask(() => cancelLast.abort());
  }), { name: 'AbortError' });
  assert.equal(cache.stats().inFlight, 0);
  assert.equal(cache.stats().pending, 0);
  assert.equal(cache.stats().aborted, 1);
  assert.equal(cache.stats().builds, 1);

  const weight = keeper.weight;
  const actor = keeper.template.instantiate();
  cache.close();
  assert.equal(retired.length, 0);
  keeper.release();
  assert.equal(retired.length, 1);
  flush();
  assert.ok(scene.geometries.length > 0);
  actor.dispose();
  assert.equal(scene.geometries.length, 0);
  assert.equal(cache.stats().entries, 0);

  const lru = createAssetFamilies(scene, retire, weight + 100);
  const pinned = await lru.acquire(raw, roles, signal);
  const a = await lru.acquire(edited(.2), roles, signal);
  assert.notEqual(a.template, pinned.template);
  a.release();
  const b = await lru.acquire(edited(.3), roles, signal);
  b.release();
  assert.ok(lru.stats().idleBytes <= weight + 100);
  assert.ok(retired.includes(a.template));
  assert.ok(!retired.includes(pinned.template) && !retired.includes(b.template));
  const warm = await lru.acquire(edited(.3), roles, signal);
  assert.equal(warm.template, b.template);
  flush();
  assert.equal(scene.geometries.length, pinned.template.geometryCount + b.template.geometryCount);
  lru.close();
  warm.release();
  pinned.release();
  flush();
  assert.equal(lru.stats().entries, 0);
  assert.equal(scene.geometries.length, 0);
  assert.equal(scene.meshes.length, 0);
  assert.equal(scene.transformNodes.length, 0);
  assert.equal(scene.materials.length, 0);
} finally {
  crypto.subtle.digest = originalDigest;
  scene.dispose();
  engine.dispose();
}
console.log('PASS Relay asset cache: shared build, isolated cancellation, bad digest, role and palette keys, bounded idle LRU and deferred final release');
