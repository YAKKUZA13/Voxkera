import { meshGreedy } from '../../../packages/voxel-core/src/voxel-greedy.ts';
import { greedyChunk } from '../../../examples/terrain/src/mesh.ts';
import { createMeshWriters } from '../../../examples/terrain/src/mesh-writers.ts';
import { maxQuads } from '../../../examples/terrain/src/meshing-protocol.ts';

export async function openMaskKernel(variant) {
  const started = performance.now();
  const url = new URL(`/${variant}/v05.js`, location.origin).href;
  const pkg = await import(/* @vite-ignore */ url);
  const imported = performance.now();
  await pkg.default();
  const instantiated = performance.now();
  if (variant === 'rayon') await pkg.initThreadPool(4);
  const ready = performance.now();
  const kernel = new pkg.MaskKernel();
  const memory = pkg.wasm_memory();
  const shared = memory.buffer instanceof SharedArrayBuffer;
  if (shared !== (variant === 'rayon')) throw new Error('Unexpected Wasm memory type');
  return {
    cold: { importMs: imported - started, instantiateMs: instantiated - imported, poolMs: ready - instantiated,
      shared, memoryBytes: memory.buffer.byteLength },
    get bytes() { return memory.buffer.byteLength; },
    run({ cells, metadata, size, flat }, stats) {
      const start = performance.now();
      const before = memory.buffer.byteLength;
      if (!kernel.reserve(cells.length, metadata.length)) throw new Error('Wasm mask input exceeds capacity');
      const allocated = performance.now();
      new Uint32Array(memory.buffer, kernel.cells_ptr(), cells.length).set(cells);
      new Float64Array(memory.buffer, kernel.palette_ptr(), metadata.length).set(metadata);
      const copied = performance.now();
      if (!kernel.build(...size, flat)) throw new Error('Wasm mask rejected its grid');
      const computed = performance.now();
      // Take a durable copy after build, which may have changed memory.buffer.
      const snapshot = new Uint32Array(memory.buffer, kernel.output_ptr(), kernel.output_words()).slice();
      const end = performance.now();
      Object.assign(stats, {
        allocateMs: allocated - start, copyInMs: copied - allocated, kernelMs: computed - copied,
        snapshotMs: end - computed, copyInBytes: cells.length * 4 + metadata.byteLength, snapshotBytes: snapshot.byteLength,
        memoryBytes: memory.buffer.byteLength, grewBytes: memory.buffer.byteLength - before, threads: kernel.thread_mask(),
      });
      return snapshot;
    },
    probeGrowth() {
      const borrowed = new Uint8Array(memory.buffer, 0, 4);
      const original = memory.buffer;
      const before = original.byteLength;
      // This uses the same long-lived handle while enlarging the address space.
      memory.grow(1);
      const after = memory.buffer.byteLength;
      if (after !== before + 65536 || original === memory.buffer ||
        (shared ? borrowed.byteLength !== 4 : borrowed.byteLength !== 0)) throw new Error('Unexpected memory.grow behaviour');
      if (!kernel.reserve(1, 2)) throw new Error('Wasm failed to reserve after memory.grow');
      new Uint32Array(memory.buffer, kernel.cells_ptr(), 1)[0] = 1;
      new Float64Array(memory.buffer, kernel.palette_ptr(), 2).set([0, 8]);
      if (!kernel.build(1, 1, 1, false) || kernel.output_words() !== 42) throw new Error('Invalid mesh after memory.grow');
      return { shared, before, after, borrowedByteLength: borrowed.byteLength, rectangles: kernel.output_words() / 7 };
    },
    close() { kernel.free(); },
  };
}

export function createMeshingJob(mask) {
  const write = createMeshWriters();
  return input => {
    const stats = {};
    const compute = mask ? (voxels, flat) => meshGreedy(voxels, flat, { denseKernel: grid => mask.run(grid, stats) }) : undefined;
    const { raw, inputVoxels, voxelMs, meshMs } = greedyChunk(input, undefined, compute);
    const { buffer, clipMs, packMs } = write(raw, input, 'exact', maxQuads(input.side, 'exact'));
    return { buffer, timing: { voxelMs, meshMs, clipMs, packMs, inputVoxels, ...stats }, memoryBytes: mask?.bytes ?? 0 };
  };
}
