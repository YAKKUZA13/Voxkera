import type { GreedyGeometry } from '@voxkera/voxel-core';
import { allocateMeshBuffers, meshBufferBytes, sealMeshBuffers } from './mesh-buffers.js';
import { visitClippedQuads, type ChunkInput } from './mesh.js';

type Storage = Pick<ReturnType<typeof allocateMeshBuffers>, 'positions' | 'normals' | 'colors' | 'indices' | 'materialIds'>;
type Writer = 'exact' | 'grow' | 'scratch';
export type WriterAccounting = { allocatedBytes: number; copiedBytes: number; scratchBytes: number };
const MAX_SCRATCH_BYTES = 8 * 1024 * 1024;
const bytesPerScratchQuad = 40 * 4 + 6 * 4 + 2;

function scratchStorage(quads: number): Storage {
  return {
    positions: new Float32Array(quads * 12), normals: new Float32Array(quads * 12),
    colors: new Float32Array(quads * 16), indices: new Uint32Array(quads * 6),
    materialIds: new Uint16Array(quads),
  };
}

function copyPrefix(target: Storage, source: Storage, quads: number) {
  target.positions.set(source.positions.subarray(0, quads * 12));
  target.normals.set(source.normals.subarray(0, quads * 12));
  target.colors.set(source.colors.subarray(0, quads * 16));
  target.indices.set(source.indices.subarray(0, quads * 6));
  target.materialIds.set(source.materialIds.subarray(0, quads));
}

function emit(
  output: Storage, quad: number, raw: GreedyGeometry, source: number,
  axis: number, u: number, v: number, plane: number, u0: number, u1: number, v0: number, v1: number,
) {
  for (let corner = 0; corner < 4; corner++) {
    const position = quad * 12 + corner * 3;
    output.positions[position + axis] = plane;
    output.positions[position + u] = corner === 1 || corner === 2 ? u1 : u0;
    output.positions[position + v] = corner >= 2 ? v1 : v0;
  }
  for (let i = 0; i < 12; i++) output.normals[quad * 12 + i] = raw.normals[source * 12 + i];
  for (let i = 0; i < 16; i++) output.colors[quad * 16 + i] = raw.colors[source * 16 + i];
  const baseDelta = (quad - source) * 4;
  for (let triangle = 0; triangle < 6; triangle += 3) {
    const from = source * 6 + triangle, to = quad * 6 + triangle;
    output.indices[to] = raw.indices[from] + baseDelta;
    output.indices[to + 1] = raw.indices[from + 2] + baseDelta;
    output.indices[to + 2] = raw.indices[from + 1] + baseDelta;
  }
  output.materialIds[quad] = raw.materialIds![source];
}

/** Reuse is local to one worker. Every transferred buffer is independently owned. */
export function createMeshWriters() {
  let scratch: Storage | undefined;
  return (raw: GreedyGeometry, input: ChunkInput, mode: Writer, limit: number) => {
    const startedAt = performance.now();
    const accounting: WriterAccounting = { allocatedBytes: 0, copiedBytes: 0, scratchBytes: 0 };
    if (mode === 'exact') {
      let count = 0;
      visitClippedQuads(raw, input.origin, input.side, () => { count++; });
      if (count > limit) throw new Error('Terrain mesh exceeds the output byte limit');
      const mesh = allocateMeshBuffers(count);
      accounting.allocatedBytes = mesh.buffer.byteLength;
      let quad = 0;
      visitClippedQuads(raw, input.origin, input.side, (source, axis, u, v, plane, u0, u1, v0, v1) => {
        emit(mesh, quad++, raw, source, axis, u, v, plane, u0, u1, v0, v1);
      });
      sealMeshBuffers(mesh);
      return { buffer: mesh.buffer, accounting, clipMs: performance.now() - startedAt, packMs: 0 };
    }

    let output = mode === 'scratch' ? scratch : undefined;
    let count = 0;
    visitClippedQuads(raw, input.origin, input.side, (source, axis, u, v, plane, u0, u1, v0, v1) => {
      if (count >= limit) throw new Error('Terrain mesh exceeds the output byte limit');
      if (!output || count === output.materialIds.length) {
        const capacity = Math.min(limit, Math.max(128, count * 2));
        const next = scratchStorage(capacity);
        accounting.allocatedBytes += capacity * bytesPerScratchQuad;
        if (output) {
          copyPrefix(next, output, count);
          accounting.copiedBytes += count * bytesPerScratchQuad;
        }
        output = next;
      }
      emit(output, count++, raw, source, axis, u, v, plane, u0, u1, v0, v1);
    });
    const clippedAt = performance.now();
    const mesh = allocateMeshBuffers(count);
    accounting.allocatedBytes += mesh.buffer.byteLength;
    if (output && count) copyPrefix(mesh, output, count);
    accounting.copiedBytes += meshBufferBytes(count) - meshBufferBytes(0);
    sealMeshBuffers(mesh);
    if (mode === 'scratch') {
      const bytes = (output?.materialIds.length ?? 0) * bytesPerScratchQuad;
      scratch = bytes <= MAX_SCRATCH_BYTES ? output : undefined;
      accounting.scratchBytes = scratch ? bytes : 0;
    }
    return { buffer: mesh.buffer, accounting, clipMs: clippedAt - startedAt, packMs: performance.now() - clippedAt };
  };
}
