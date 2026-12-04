import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { packMeshBuffers } from '../examples/terrain/src/mesh-buffers.js';
import { meshChunk, prepareChunk } from '../examples/terrain/src/mesh.js';
import { createMeshingPool, lifecycleStats, TerrainWorkerFault } from '../examples/terrain/src/meshing-pool.js';
import type { Reply, Request } from '../examples/terrain/src/meshing-protocol.js';
import { makeWorld } from '../examples/terrain/src/world.js';

class WorkerFixture {
  onmessage: Worker['onmessage'] = null;
  onerror: Worker['onerror'] = null;
  onmessageerror: Worker['onmessageerror'] = null;
  current?: Extract<Request, {type: 'mesh'}>;
  terminated = false;
  postMessage(message: Request, transfer: ArrayBuffer[]) {
    const copy = structuredClone(message, { transfer });
    if (copy.type === 'ping') queueMicrotask(() => this.receive({ type: 'ready', buffer: copy.buffer }));
    else this.current = copy;
  }
  receive(reply: Reply) { this.onmessage?.call(this as unknown as Worker, { data: reply } as MessageEvent); }
  deliver(message = this.current!) {
    const { geometry, work } = meshChunk(message.input);
    this.receive({ type: 'mesh', id: message.id, buffer: packMeshBuffers(geometry).buffer, work, packMs: 0,
      writer: { allocatedBytes: 0, copiedBytes: 0, scratchBytes: 0 } });
  }
  crash() { this.onerror?.call(this as unknown as AbstractWorker, { preventDefault() {}, message: 'Test failure' } as ErrorEvent); }
  terminate() {
    assert.equal(this.onmessage, null);
    assert.equal(this.onerror, null);
    assert.equal(this.onmessageerror, null);
    this.terminated = true;
  }
}

const world = makeWorld(16, 'empty', 417, 1);
world.paint([[0, 0, 0]], 2);
const makeJob = () => prepareChunk(world, 0);
const stats = lifecycleStats(), fixtures: WorkerFixture[] = [];
const pool = createMeshingPool(2, 'exact', stats, () => {
  const worker = new WorkerFixture();
  fixtures.push(worker);
  return worker;
});
await pool.ready;

const before = new AbortController(), untouched = makeJob();
before.abort();
await assert.rejects(pool.submit([untouched], before.signal), { name: 'AbortError' });
assert.equal(untouched.input.halo.byteLength, untouched.inputBytes);

const executing = new AbortController(), queued = new AbortController();
const detached = makeJob(), queuedMesh = makeJob();
const first = pool.submit([detached], executing.signal), unaffected = pool.submit([makeJob()]);
const third = pool.submit([queuedMesh], queued.signal);
assert.equal(pool.status().waiting, 1);
assert.equal(detached.input.halo.byteLength, 0);
queued.abort();
await assert.rejects(third, { name: 'AbortError' });
assert.equal(queuedMesh.input.halo.byteLength, queuedMesh.inputBytes);

const obsolete = fixtures[0].onmessage;
executing.abort();
await assert.rejects(first, { name: 'AbortError' });
assert.equal(fixtures[0].terminated, true);
obsolete?.call(fixtures[0] as unknown as Worker, { data: { type: 'ready', buffer: new ArrayBuffer(1) } } as MessageEvent);
fixtures[1].deliver();
assert.equal((await unaffected)[0].geometry.materialIds.length, 6);

const faulty = pool.submit([makeJob()]);
fixtures[1].crash();
await assert.rejects(faulty, TerrainWorkerFault);
await setImmediate();
const recovered = pool.submit([makeJob()]);
fixtures.filter(worker => !worker.terminated && worker.current).at(-1)!.deliver();
assert.equal((await recovered)[0].geometry.materialIds.length, 6);
assert.equal(stats.replacements, 2);

for (let index = 0; index < 24; index++) {
  const controller = new AbortController();
  const task = pool.submit([makeJob()], controller.signal);
  controller.abort();
  await assert.rejects(task, { name: 'AbortError' });
  await setImmediate();
  assert.equal(stats.abortListeners, 0);
  assert.equal(stats.workerHandlers, 6);
  assert.deepEqual(pool.status(), { admitted: 0, admittedBytes: 0, waiting: 0, running: 0 });
}
pool.close();
assert.equal(stats.cancelledBefore, 1);
assert.equal(stats.cancelledQueued, 1);
assert.equal(stats.cancelledCompute, 25);
assert.equal(stats.workersStarted, stats.workersStopped);
assert.equal(stats.workerHandlers, 0);
assert.equal(stats.abortListeners, 0);
console.log('PASS terrain worker lifecycle: abort before transfer, queued and running ownership, late replies, faults, retries and listener cleanup');
