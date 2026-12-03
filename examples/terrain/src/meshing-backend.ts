import { meshChunk, prepareChunk } from './mesh.js';
import { createMeshingPool, type MeshResult, type Prepared } from './meshing-pool.js';
import type { World } from './world.js';

export type TerrainBackend = 'scalar' | 'scalar-sliced' | 'transfer' | 'transfer-packed';

export function createTerrainMesher(requested: TerrainBackend, workers: 2 | 4) {
  let pool: ReturnType<typeof createMeshingPool> | undefined;
  let backend = requested, fallback: string | undefined, startupMs: number | undefined;
  return {
    status() { return { requested, backend, fallback, workers: pool?.size ?? 0, startupMs }; },
    close() { pool?.close(); },
    async build(world: World, ids: readonly number[], yieldFrame: () => Promise<unknown>) {
      const enqueuedAt = performance.now();
      const jobs = ids.map(id => prepareChunk(world, id));
      let output: MeshResult[];
      if (isTransfer(backend) && (!pool || pool.closed)) {
        pool = createMeshingPool(workers, backend === 'transfer' ? 'legacy' : 'packed');
        try {
          startupMs = await pool.ready;
        } catch (error) {
          fallback = String(error);
          backend = 'scalar';
          pool = undefined;
        }
      }
      if (isTransfer(backend)) output = await pool!.submit(jobs);
      else output = await scalar(jobs, backend === 'scalar-sliced' ? yieldFrame : undefined);
      return output.map((result, index) => {
        const { geometry, work, dispatchAt, receivedAt, packMs, materializeMs, outputTransferBytes,
          pendingChunks, pendingBytes } = result;
        const { input, haloMs, ...trace } = jobs[index];
        return { geometry, trace: { ...trace, backend, dispatchAt, receivedAt, inputVoxels: work.inputVoxels,
          quads: geometry.materialIds.length, outputTransferBytes,
          times: { haloMs, voxelMs: work.voxelMs, meshMs: work.meshMs, clipMs: work.clipMs, packMs, materializeMs },
          queue: { enqueuedAt, waitMs: dispatchAt - enqueuedAt, pendingChunks, pendingBytes },
        } };
      });
    },
  };
}

function isTransfer(backend: TerrainBackend) {
  return backend === 'transfer' || backend === 'transfer-packed';
}

async function scalar(jobs: readonly Prepared[], yieldFrame?: () => Promise<unknown>) {
  const results: MeshResult[] = [];
  let pendingBytes = jobs.reduce((sum, job) => sum + job.inputBytes, 0);
  for (const [index, job] of jobs.entries()) {
    if (index && yieldFrame) await yieldFrame();
    const dispatchAt = performance.now();
    const { geometry, work } = meshChunk(job.input);
    results.push({ geometry, work, dispatchAt, receivedAt: performance.now(), packMs: 0, materializeMs: 0,
      outputTransferBytes: 0, pendingChunks: jobs.length - index, pendingBytes });
    pendingBytes -= job.inputBytes;
  }
  return results;
}
