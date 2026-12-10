import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { compileCharacterAsset, createPackedCharacterPoses, createRuntimeModelPipeline } from '@voxkera/voxel-babylon';
import { prepareRuntimeModel, type RuntimeWorkRequest } from '../packages/voxel-babylon/src/runtime-model-work.js';
import { createRuntimePublication } from '../packages/voxel-babylon/src/runtime-model-publication.js';

const source = new Uint8Array(readFileSync('examples/asset-game/public/assets/studio-owl.json'));
class TestWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror = null;
  onmessageerror = null;
  stopped = false;
  postMessage(message: RuntimeWorkRequest, transfer: ArrayBuffer[]) {
    const request = structuredClone(message, { transfer });
    setTimeout(() => {
      if (this.stopped) return;
      try {
        const now = performance.timeOrigin + performance.now();
        const prepared = prepareRuntimeModel(request.source, request.maxPreparedBytes, request.roles);
        const buffers = prepared.parts.map(part => {
          assert.ok([part.indices, part.colors, part.normals].every(view => view.buffer === part.positions.buffer));
          return part.positions.buffer;
        });
        const reply = structuredClone({ id: request.id, beganAt: now, sentAt: now, prepared }, { transfer: buffers });
        assert.ok(buffers.every(buffer => buffer.byteLength === 0));
        this.onmessage?.({ data: reply });
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error), quota: false } });
      }
    }, 0);
  }
  terminate() { this.stopped = true; }
}
const engine = new NullEngine();
const scene = new Scene(engine);
let observe = () => {};
const schedule = (callback: FrameRequestCallback) => setTimeout(() => {
  observe();
  callback(performance.now());
}, 0) as unknown as number;
Object.assign(globalThis, { Worker: TestWorker, requestAnimationFrame: schedule,
  cancelAnimationFrame: (id: number) => clearTimeout(id) });
const pipeline = createRuntimeModelPipeline(scene, { workers: 1, frameBudgetMs: .001 });
const enabled = () => scene.meshes.filter(mesh => mesh.isEnabled()).length;

const first = await pipeline.create(source);
assert.ok(source.byteLength > 0);
const buffer = new Uint8Array(source).buffer;
const transferred = pipeline.createTransferred(buffer, { backend: 'typescript' });
assert.equal(buffer.byteLength, 0);
const scalar = await transferred;
assert.equal(scalar.timings.backend, 'typescript');
assert.equal(first.template.geometryCount, scalar.template.geometryCount);
assert.equal(first.timings.geometryBytes, scalar.timings.geometryBytes);
scalar.template.dispose();
assert.equal(enabled(), 0);

let frames = 0;
observe = () => { frames++; assert.equal(enabled(), 0, 'staged mesh became visible before commit'); };
const { instances } = await pipeline.instantiateBatch(first.template, [
  { position: [1, 0, 0], options: { materials: { all: { alpha: .8 } } } }, { position: [2, 0, 0] },
]);
assert.ok(frames > 3, 'expected multiple preparation frames');
assert.equal(instances.length, 2);
assert.ok(enabled() > 0);
instances.forEach(instance => instance.dispose());
assert.equal(first.template.liveInstances, 0);

const cancel = new AbortController();
let stagedFrames = 0;
observe = () => {
  assert.equal(enabled(), 0);
  if (++stagedFrames === 4) cancel.abort(new DOMException('test cancellation', 'AbortError'));
};
await assert.rejects(pipeline.instantiateBatch(first.template, [{}, {}], cancel.signal), { name: 'AbortError' });
assert.equal(first.template.liveInstances, 0);

let checks = 0;
observe = () => {};
const beforeStale = scene.meshes.length;
await assert.rejects(pipeline.create(source, { isCurrent: () => ++checks < 5 }), { name: 'AbortError' });
assert.equal(scene.meshes.length, beforeStale);
await assert.rejects(pipeline.createBatch([
  { id: 'a', source, dependsOn: ['b'] }, { id: 'b', source, dependsOn: ['a'] },
]), /Cyclic/);
const batch = await pipeline.createBatch([
  { id: 'child', source, dependsOn: ['base'] }, { id: 'base', source },
]);
assert.deepEqual(batch.map(item => item.batchId), ['child', 'base']);
batch.forEach(item => item.template.dispose());
first.template.dispose();
assert.equal(scene.meshes.length, 0);
for (const name of ['active', 'preparing', 'waiting', 'preparedBytes', 'sourceBytes', 'batchSourceBytes'] as const) {
  assert.equal(pipeline.status()[name], 0, name);
}
pipeline.dispose();
assert.equal(pipeline.status().workers, 0);
const policy = createRuntimePublication({ frameBudgetMs: 1, maxQueuedSteps: 1 });
const controller = new AbortController();
const pending = policy.submit(() => assert.fail('Cancelled publication ran'), controller.signal);
assert.throws(() => policy.submit(() => {}, controller.signal), /queue is full/);
controller.abort();
await assert.rejects(pending);
assert.equal(policy.status().queuedSteps, 0);
assert.equal(policy.status().rejectedByQuota, 1);
Object.assign(globalThis, { Worker: undefined });
const fallback = createRuntimeModelPipeline(scene);
assert.throws(() => createRuntimeModelPipeline(scene, { preparation: { backend: 'worker-transfer' } }), /requires a supported/);
const recovered = await fallback.create(source);
assert.equal(recovered.timings.backend, 'typescript');
recovered.template.dispose();
fallback.dispose();
const compiled = compileCharacterAsset(JSON.parse(new TextDecoder().decode(source)));
assert.equal(compiled.ok, true);
if (!compiled.ok) throw new Error('Expected compiled fixture');
const poses = createPackedCharacterPoses(compiled.asset.recipe, 1);
const parts = compiled.asset.recipe.parts;
const rootPart = parts.find(part => !part.parent)!;
const handle = poses.spawn(Matrix.Identity());
assert.equal(poses.flush(), parts.length);
assert.equal(poses.flush(), 0);
poses.applyPose(handle, [{ part: rootPart.id, translation: [1, 0, 0], rotation: [0, 0, 0] }]);
assert.equal(poses.flush(), parts.length);
poses.release(handle);
const replacement = poses.spawn(Matrix.Identity());
assert.notEqual(replacement, handle);
assert.throws(() => poses.release(handle), /Stale packed character handle/);
poses.release(replacement);
assert.equal(poses.liveCount, 0);
engine.dispose();
console.log('PASS runtime managers: Worker transfer, scalar parity, dependency batches, cooperative commit, stale results and cleanup');
