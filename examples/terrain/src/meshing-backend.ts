import { meshChunk, prepareChunk } from './mesh.js';
import { createMeshingPool, type MeshResult, type Prepared } from './meshing-pool.js';
import { MAX_JOBS, type TransferFormat } from './meshing-protocol.js';
import type { MeshPlanes, World } from './world.js';

const transferFormats = {
  transfer: 'legacy', 'transfer-packed': 'packed', 'transfer-exact': 'exact',
  'transfer-grow': 'grow', 'transfer-scratch': 'scratch',
} as const satisfies Record<string, TransferFormat>;
type TransferBackend = keyof typeof transferFormats;
export type TerrainBackend = 'scalar' | 'scalar-sliced' | TransferBackend;

export function parseTerrainBackend(request: string | null): TerrainBackend {
  if (request === 'scalar-sliced') return request;
  return request && Object.hasOwn(transferFormats, request) ? request as TransferBackend : 'scalar';
}

export function createTerrainMesher(requested: TerrainBackend, workers: 2 | 4) {
  let pool: ReturnType<typeof createMeshingPool> | undefined;
  let backend = requested, fallback: string | undefined, startupMs: number | undefined;
  let transferTurn = Promise.resolve();

  function transfer(jobs: readonly Prepared[], signal?: AbortSignal) {
    const turn = transferTurn.then(async () => {
      signal?.throwIfAborted();
      if (isTransfer(backend) && (!pool || pool.closed)) {
        pool = createMeshingPool(workers, transferFormats[backend]);
        try {
          startupMs = await pool.ready;
        } catch (error) {
          fallback = String(error);
          backend = 'scalar';
          pool = undefined;
        }
      }
      const output: MeshResult[] = [];
      for (let start = 0; start < jobs.length; start += MAX_JOBS) {
        signal?.throwIfAborted();
        const batch = jobs.slice(start, start + MAX_JOBS);
        const results = isTransfer(backend) ? await pool!.submit(batch) : await scalar(batch);
        output.push(...results);
      }
      return output;
    });
    transferTurn = turn.then(() => {}, () => {});
    return turn;
  }
  return {
    status() { return { requested, backend, fallback, workers: pool?.size ?? 0, startupMs }; },
    close() { pool?.close(); },
    async build(world: World, ids: readonly number[], yieldFrame: () => Promise<unknown>, signal?: AbortSignal,
      selectPlanes?: (id: number) => MeshPlanes | undefined) {
      const enqueuedAt = performance.now();
      const jobs = ids.map(id => prepareChunk(world, id, selectPlanes?.(id)));
      const output = isTransfer(backend) ? await transfer(jobs, signal)
        : await scalar(jobs, backend === 'scalar-sliced' ? yieldFrame : undefined, signal);
      return output.map((result, index) => {
        const { geometry, work, dispatchAt, receivedAt, packMs, materializeMs, outputTransferBytes,
          pendingChunks, pendingBytes, writer } = result;
        const { input, haloMs, ...trace } = jobs[index];
        return { geometry, trace: { ...trace, planes: input.planes, backend, dispatchAt, receivedAt, inputVoxels: work.inputVoxels,
          quads: geometry.materialIds.length, outputTransferBytes, writer,
          times: { haloMs, voxelMs: work.voxelMs, meshMs: work.meshMs, clipMs: work.clipMs, packMs, materializeMs },
          queue: { enqueuedAt, waitMs: dispatchAt - enqueuedAt, pendingChunks, pendingBytes },
        } };
      });
    },
  };
}

function isTransfer(backend: TerrainBackend): backend is TransferBackend {
  return Object.hasOwn(transferFormats, backend);
}

async function scalar(jobs: readonly Prepared[], yieldFrame?: () => Promise<unknown>, signal?: AbortSignal) {
  const results: MeshResult[] = [];
  let pendingBytes = jobs.reduce((sum, job) => sum + job.inputBytes, 0);
  for (const [index, job] of jobs.entries()) {
    if (index && yieldFrame) await yieldFrame();
    signal?.throwIfAborted();
    const dispatchAt = performance.now();
    const { geometry, work } = meshChunk(job.input);
    results.push({ geometry, work, dispatchAt, receivedAt: performance.now(), packMs: 0, materializeMs: 0,
      outputTransferBytes: 0, pendingChunks: jobs.length - index, pendingBytes });
    pendingBytes -= job.inputBytes;
  }
  return results;
}
