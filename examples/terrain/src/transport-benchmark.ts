import { isMeshBuffers, packMeshBuffers, type TerrainMesh } from './mesh-buffers.js';
import { meshChunk, prepareChunk } from './mesh.js';
import { createMeshingPool, lifecycleStats } from './meshing-pool.js';
import { MAX_INPUT_BYTES, reserveMeshBytes } from './meshing-protocol.js';
import type { MeshTransport } from './meshing-transport.js';
import { MAX_RESIDENT_PACKETS, runMeshingWindow } from './meshing-window.js';
import { makeWorld } from './world.js';

const seed = 417;
const profiles = [
  { fixture: 'mixed', side: 16, count: 1 },
  { fixture: 'mixed', side: 32, count: 4 },
  { fixture: 'mixed', side: 32, count: 8 },
  { fixture: 'sparse', side: 64, count: 8 },
] as const;

function verify(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function meshHash(geometry: TerrainMesh) {
  verify(isMeshBuffers(geometry) && geometry.buffer instanceof ArrayBuffer, 'Expected a receiver-owned MeshBuffers packet');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', geometry.buffer));
  return [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function rejection(promise: Promise<unknown>, matches: (reason: unknown) => boolean) {
  try { await promise; }
  catch (reason) {
    verify(matches(reason), `Unexpected terrain rejection: ${String(reason)}`);
    return;
  }
  throw new Error('Expected terrain promise rejection');
}

const aborted = (reason: unknown) => reason instanceof DOMException && reason.name === 'AbortError';

async function checkLifecycle(mode: MeshTransport, workers: 2 | 4) {
  const stats = lifecycleStats();
  const pool = createMeshingPool(workers, 'exact', stats, undefined, mode);
  const world = makeWorld(16, 'mixed', seed, 1);
  const job = () => prepareChunk(world, 0);
  const expected = await meshHash(packMeshBuffers(meshChunk(job().input).geometry));
  try {
    await pool.ready;
    const before = new AbortController();
    before.abort();
    await rejection(pool.submit([job()], before.signal), aborted);
    const active = new AbortController(), queued = new AbortController();
    const activeJob = job(), queuedJob = job();
    const first = rejection(pool.submit([activeJob], active.signal), aborted);
    const neighbors = pool.submit(Array.from({ length: workers - 1 }, job));
    const pending = rejection(pool.submit([queuedJob], queued.signal), aborted);
    verify(pool.status().waiting === 1 && pool.status().running === workers, 'Cancellation control did not fill the pool');
    queued.abort();
    active.abort();
    await Promise.all([first, pending, neighbors]);
    verify(activeJob.input.halo.byteLength === (mode === 'transfer' ? 0 : activeJob.inputBytes), 'Wrong dispatched ownership on abort');
    verify(queuedJob.input.halo.byteLength === queuedJob.inputBytes, 'Queued cancellation changed the source');

    const burst = Array.from({ length: workers + 2 }, job);
    const admitted = pool.submit(burst);
    if (mode !== 'transfer') burst[0].input.halo.fill(255);
    verify(pool.status().waiting > 0, 'Drain control has no queued jobs');
    const drain = pool.drain();
    const late = rejection(pool.submit([job()]), reason => reason instanceof Error && reason.message.includes('draining'));
    const [results] = await Promise.all([admitted, drain, late]);
    verify((await Promise.all(results.map(item => meshHash(item.geometry)))).every(hash => hash === expected),
      'Drain lost a result or a worker observed the sender mutation');
    verify(pool.closed && pool.status().admitted === 0 && pool.status().admittedBytes === 0, 'Drain left pending work');
    verify(stats.cancelledBefore === 1 && stats.cancelledQueued === 1 && stats.cancelledCompute === 1 && stats.replacements === 1,
      'Incorrect cancellation counters');
  } finally { pool.close(); }
  verify(stats.workersStarted === stats.workersStopped && stats.workerHandlers === 0 && stats.abortListeners === 0,
    'Drain leaked worker or abort handlers');

  const closeStats = lifecycleStats();
  const closed = createMeshingPool(workers, 'exact', closeStats, undefined, mode);
  try {
    await closed.ready;
    const hardClose = rejection(closed.submit(Array.from({ length: workers + 2 }, job)), aborted);
    const startedDrain = rejection(closed.drain(), aborted);
    closed.close();
    await Promise.all([hardClose, startedDrain]);
    verify(closed.status().admitted === 0 && closed.status().admittedBytes === 0, 'Close left reservations');
  } finally { closed.close(); }
  verify(closeStats.workerHandlers === 0 && closeStats.workersStarted === closeStats.workersStopped, 'Close leaked workers');
  return { drained: workers + 2, cancelled: stats, closed: closeStats };
}

async function measureTransport(mode: MeshTransport, workers: 2 | 4, repeats: number, smoke: boolean, controls: boolean) {
  verify(crossOriginIsolated && typeof SharedArrayBuffer === 'function', 'Transport benchmark requires COOP/COEP');
  const stats = lifecycleStats();
  const pool = createMeshingPool(workers, 'exact', stats, undefined, mode);
  const counters = new Map<number, { messages: number; inputBytes: number; outputBytes: number }>();
  const windowStats = { peakJobs: 0, peakInputBytes: 0, peakReservedOutputBytes: 0 };
  const limits = { jobs: workers, inputBytes: MAX_INPUT_BYTES, outputBytes: MAX_RESIDENT_PACKETS };
  let messages = 0, inputBytes = 0, outputBytes = 0;
  try {
    const startupMs = await pool.ready;
    const cases = [];
    for (const { fixture, side, count } of smoke ? profiles.slice(0, 3) : profiles) {
      const world = makeWorld(side, fixture, seed, count);
      const plans = world.ids.map(chunk => ({ chunk, inputBytes: (side + 2) ** 3,
        outputBytes: reserveMeshBytes(side, 'exact'), priority: () => 'visible-edit' as const }));
      const expected = await Promise.all(plans.map(async ({ chunk }) =>
        meshHash(packMeshBuffers(meshChunk(prepareChunk(world, chunk).input).geometry))));
      const batches = [];
      let retained: TerrainMesh | undefined;
      for (let repeat = 0; repeat <= repeats; repeat++) {
        const enqueuedAt = performance.now();
        const results = await runMeshingWindow(plans, limits, async (plan, queue) => {
          const job = prepareChunk(world, plan.chunk);
          const [result] = await pool.submit([job]);
          const probe = result.transport;
          verify(probe, 'Missing worker transport telemetry');
          const local = counters.get(probe.lane) ?? { messages: 0, inputBytes: 0, outputBytes: 0 };
          local.messages++;
          local.inputBytes += job.inputBytes;
          local.outputBytes += result.outputTransferBytes;
          verify(probe.messages === local.messages && probe.inputBytes === local.inputBytes && probe.outputBytes === local.outputBytes,
            'Producer FIFO or local aggregation differs from the accepted results');
          counters.set(probe.lane, local);
          messages++;
          inputBytes += plan.inputBytes;
          outputBytes += result.outputTransferBytes;
          return { geometry: result.geometry, trace: { chunk: plan.chunk, inputBytes: job.inputBytes,
            outputBytes: result.outputTransferBytes, haloMs: job.haloMs, queueMs: result.dispatchAt - queue.enqueuedAt,
            pendingJobs: queue.pendingChunks, work: result.work, packMs: result.packMs, materializeMs: result.materializeMs,
            receiverCopiedBytes: result.writer?.receiverCopiedBytes, transport: probe } };
        }, windowStats, undefined, () => performance.now(), enqueuedAt);
        const wallMs = performance.now() - enqueuedAt;
        const hashes = await Promise.all(results.map(result => meshHash(result.geometry)));
        verify(hashes.every((hash, index) => hash === expected[index]), `Different mesh bytes on ${fixture} ${side}³ ×${count}`);
        retained ??= results[0].geometry;
        if (repeat) batches.push({ wallMs, jobs: results.map(result => result.trace) });
      }
      verify(retained && await meshHash(retained) === expected[0], 'Later jobs changed a privately retained mesh');
      cases.push({ fixture, side, count, hashes: expected, batches });
    }
    const lanes = [...counters];
    const sum = (field: 'messages' | 'inputBytes' | 'outputBytes') => lanes.reduce((total, [, lane]) => total + lane[field], 0);
    verify(sum('messages') === messages && sum('inputBytes') === inputBytes && sum('outputBytes') === outputBytes,
      'Worker-local reduction omitted results');
    verify(pool.status().admitted === 0 && pool.status().admittedBytes === 0, 'Measurement left reservations');
    await pool.drain();
    return { startupMs, limits, windowStats, totals: { messages, inputBytes, outputBytes, lanes }, cases,
      ...(controls && { lifecycle: await checkLifecycle(mode, workers) }) };
  } finally { pool.close(); }
}

Object.assign(window, { measureTerrainTransport: measureTransport });
