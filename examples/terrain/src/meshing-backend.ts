import { meshBufferBytes } from './mesh-buffers.js';
import type { LodStep } from './lod-grid.js';
import { meshChunk, prepareChunk } from './mesh.js';
import { createMeshingPolicy } from './meshing-policy.js';
import { createMeshingPool, lifecycleStats, TerrainWorkerFault, type MeshResult, type Prepared } from './meshing-pool.js';
import { MAX_INPUT_BYTES, MAX_JOBS, reserveMeshBytes, type TransferFormat } from './meshing-protocol.js';
import { MAX_RESIDENT_PACKETS, runMeshingWindow, SupersededMesh,
  type MeshPriority, type QueueSample, type WindowStats } from './meshing-window.js';
import type { MeshPlanes, World } from './world.js';

const transferFormats = {
  transfer: 'legacy', 'transfer-packed': 'packed', 'transfer-exact': 'exact',
  'transfer-grow': 'grow', 'transfer-scratch': 'scratch',
} as const satisfies Record<string, TransferFormat>;
type TransferBackend = keyof typeof transferFormats;
export type TerrainBackend = 'scalar' | 'scalar-sliced' | 'auto' | TransferBackend;

export function parseTerrainBackend(request: string | null): TerrainBackend {
  if (request === 'scalar-sliced' || request === 'auto') return request;
  return request && Object.hasOwn(transferFormats, request) ? request as TransferBackend : 'scalar';
}

export function createTerrainMesher(requested: TerrainBackend, workers: 2 | 4) {
  let pool: ReturnType<typeof createMeshingPool> | undefined;
  let opening: Promise<void> | undefined;
  let backend = requested, fallback: string | undefined, startupMs: number | undefined;
  let turn = Promise.resolve();
  const policy = createMeshingPolicy(globalThis.navigator?.hardwareConcurrency ?? 4);
  const windowStats: WindowStats = { peakJobs: 0, peakInputBytes: 0, peakReservedOutputBytes: 0 };
  const routes = { scalar: 0, transfer: 0 };
  const lifecycle = lifecycleStats();
  let closed = false, retries = 0, injectedFaults = 0;

  async function getPool(format: TransferFormat, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (closed) throw new DOMException('Terrain mesher closed', 'AbortError');
    if (!pool || pool.closed) {
      const current = createMeshingPool(workers, format, lifecycle);
      pool = current;
      opening = current.ready.then(ms => { if (pool === current) startupMs = ms; }, error => {
        if (pool !== current) throw error;
        pool = undefined;
        if (closed || startupMs !== undefined) throw error;
        fallback = String(error);
        backend = 'scalar';
      });
    }
    if (!signal) await opening;
    else {
      let abort!: () => void;
      const cancellation = new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        lifecycle.abortListeners++;
      });
      try { await Promise.race([opening, cancellation]); }
      finally {
        signal.removeEventListener('abort', abort);
        lifecycle.abortListeners--;
      }
    }
    return pool;
  }

  return {
    status() { return { requested, backend, fallback, workers: pool?.size ?? 0, startupMs,
      window: { ...windowStats, ...routes, ...lifecycle, retries, scratchBytes: pool?.scratchBytes ?? 0, pool: pool?.status() } }; },
    close() { closed = true; pool?.close(); },
    stopWorkers() {
      const current = pool;
      pool = undefined;
      opening = undefined;
      current?.close();
    },
    injectFaults(count: number) { injectedFaults = count; },
    build(world: World, ids: readonly number[], yieldFrame: () => Promise<unknown>, signal?: AbortSignal,
      selectPlanes?: (id: number) => MeshPlanes | undefined, priority?: (id: number) => MeshPriority, lod?: LodStep) {
      signal?.throwIfAborted();
      const enqueuedAt = performance.now(), epoch = world.epoch;
      const side = world.regionSide;
      const format = isTransfer(requested) ? transferFormats[requested] : 'exact';
      const plans = ids.map(id => {
        const planes = selectPlanes?.(id), dependencies = world.meshVersion(id), revision = world.versions[id];
        const profile = { side, density: world.occupancy(id), fixture: world.fixture, masked: !!planes };
        return {
          profile, estimate: policy.estimate(profile), inputBytes: (side + 2) ** 3, outputBytes: reserveMeshBytes(side, format),
          priority: () => priority?.(id) ?? 'background',
          open() {
            if (!world.isCurrent(id, dependencies)) throw new SupersededMesh();
            return { ...prepareChunk(world, id, planes, lod), epoch, revision, dependencies };
          },
        };
      });
      const batchMs = plans.reduce((sum, plan) => sum + plan.estimate.ms, 0);
      const execute = turn.then(async () => {
        if (closed) throw new DOMException('Terrain mesher closed', 'AbortError');
        let lastScalarYield = performance.now(), scalarCount = 0;
        const run = async (plan: typeof plans[number], queue: QueueSample) => {
          signal?.throwIfAborted();
          let selected = backend;
          const currentPriority = plan.priority();
          if (selected === 'auto') {
            selected = policy.transfer(plan.profile, plan.estimate.ms, plan.estimate.bytes, batchMs,
              !!pool && !pool.closed && startupMs !== undefined, performance.now() - enqueuedAt, currentPriority)
              ? 'transfer-exact' : 'scalar';
          }
          async function attempt() {
            const workerPool = isTransfer(selected) ? await getPool(format, signal) : undefined;
            if (!workerPool && isTransfer(selected)) selected = 'scalar';
            if (!workerPool && (selected === 'scalar-sliced' ? scalarCount > 0
              : (requested === 'auto' || fallback) && performance.now() - lastScalarYield >= 4)) {
              await yieldFrame();
              lastScalarYield = performance.now();
            }
            signal?.throwIfAborted();
            const job = plan.open();
            if (workerPool) {
              routes.transfer++;
              const crash = injectedFaults > 0;
              if (crash) injectedFaults--;
              const [result] = await workerPool.submit([job], signal, crash);
              return { job, result };
            }
            routes.scalar++;
            scalarCount++;
            return { job, result: scalar(job) };
          }
          const { job, result } = await attempt().catch(error => {
            signal?.throwIfAborted();
            if (!(error instanceof TerrainWorkerFault) || closed) throw error;
            retries++;
            // The first halo may be detached. The retry takes a fresh snapshot after checking the same versions.
            return attempt();
          });
          const { geometry, work, dispatchAt, receivedAt, packMs, materializeMs, outputTransferBytes, writer } = result;
          const { input, haloMs, ...trace } = job;
          if (requested === 'auto') policy.observe(plan.profile, work.voxelMs + work.meshMs + work.clipMs, meshBufferBytes(geometry.materialIds.length));
          return { geometry, trace: { ...trace, planes: input.planes, backend: selected, dispatchAt, receivedAt, inputVoxels: work.inputVoxels,
            quads: geometry.materialIds.length, outputTransferBytes, writer,
            times: { haloMs, voxelMs: work.voxelMs, meshMs: work.meshMs, clipMs: work.clipMs, packMs, materializeMs },
            queue: { ...queue, priority: currentPriority, waitMs: dispatchAt - queue.enqueuedAt },
          } };
        };
        const jobs = backend === 'scalar' || backend === 'scalar-sliced' ? 1 : Math.min(MAX_JOBS, workers);
        return runMeshingWindow(plans, { jobs, inputBytes: MAX_INPUT_BYTES, outputBytes: MAX_RESIDENT_PACKETS },
          run, windowStats, signal, () => performance.now(), enqueuedAt);
      });
      turn = execute.then(() => {}, () => {});
      return execute;
    },
  };
}

function isTransfer(backend: TerrainBackend): backend is TransferBackend {
  return Object.hasOwn(transferFormats, backend);
}

function scalar(job: Prepared): MeshResult {
  const dispatchAt = performance.now();
  const { geometry, work } = meshChunk(job.input);
  return { geometry, work, dispatchAt, receivedAt: performance.now(), packMs: 0, materializeMs: 0, outputTransferBytes: 0 };
}
