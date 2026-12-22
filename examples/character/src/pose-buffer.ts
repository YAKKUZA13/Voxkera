import type { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { createAffineThinInstanceBounds } from '../../../packages/voxel-babylon/src/thin-instance-bounds.js';

const matrixFloats = 16;
const matrixBytes = matrixFloats * Float32Array.BYTES_PER_ELEMENT;
const maxRanges = 8;

/** Owns the client-side view of a Babylon thin-instance matrix buffer. */
export function createPoseBuffer(mesh: Mesh, slots: number, bounds?: 'corners' | 'affine') {
  const data = new Float32Array(slots * matrixFloats);
  const changed = new Uint8Array(slots);
  let count = 0;
  let pickingMatrices: Matrix[] | undefined;
  const updateAffineBounds = bounds === 'affine' ? createAffineThinInstanceBounds() : undefined;
  mesh.thinInstanceSetBuffer('matrix', data, matrixFloats, false);

  function write(index: number, current: Matrix, sent?: Matrix) {
    if (sent) {
      const start = index * matrixFloats;
      let dirty = false;
      for (let i = 0; i < matrixFloats; i++) {
        if (data[start + i] !== Math.fround(current.m[i])) { dirty = true; break; }
      }
      if (!dirty) return;
      sent.copyFrom(current);
      changed[index] = 1;
    }
    // Keep Babylon's CPU picking cache on the same matrix that is submitted.
    mesh.thinInstanceSetMatrixAt(index, sent ?? current, false);
    count++;
  }

  function writePacked(index: number, current: Matrix) {
    const offset = index * matrixFloats;
    for (let i = 0; i < matrixFloats; i++) {
      if (data[offset + i] === Math.fround(current.m[i])) continue;
      current.copyToArray(data, offset);
      pickingMatrices?.[index].copyFrom(current);
      changed[index] = 1;
      count++;
      break;
    }
  }

  function flush(full: boolean) {
    if (!count) return { slots: 0, writes: 0, matrixBytes: 0, boundsMs: 0, cornerScans: 0 };
    const updated = count;
    count = 0;
    let runs = 0;
    if (!full) for (let i = 0; i < slots; i++) {
      if (changed[i] && (i === 0 || !changed[i - 1])) runs++;
    }
    const uploadAll = full || updated === slots || runs > maxRanges;
    if (uploadAll) mesh.thinInstanceBufferUpdated('matrix');
    else for (let first = 0; first < slots;) {
      if (!changed[first]) { first++; continue; }
      let end = first + 1;
      while (end < slots && changed[end]) end++;
      const offset = first * matrixFloats;
      mesh.thinInstancePartialBufferUpdate('matrix', data.subarray(offset, end * matrixFloats), offset);
      first = end;
    }
    changed.fill(0);
    const started = bounds ? performance.now() : 0;
    const projected = updateAffineBounds?.(mesh, data, slots);
    if (!projected) mesh.thinInstanceRefreshBoundingInfo();
    return { slots: updated, writes: uploadAll ? 1 : runs, matrixBytes: (uploadAll ? slots : updated) * matrixBytes,
      boundsMs: bounds ? performance.now() - started : 0, cornerScans: Number(!projected) };
  }

  function verify(gl: WebGL2RenderingContext) {
    const buffer = mesh.getVertexBuffer('world0')?.getBuffer()?.underlyingResource as WebGLBuffer | undefined;
    if (!buffer) throw new Error('Missing GPU matrix buffer');
    const actual = new Float32Array(data.length);
    const previous = gl.getParameter(gl.COPY_READ_BUFFER_BINDING) as WebGLBuffer | null;
    try {
      gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, actual);
    } finally { gl.bindBuffer(gl.COPY_READ_BUFFER, previous); }
    if (gl.getError() !== gl.NO_ERROR || actual.some((value, i) => value !== data[i])) {
      throw new Error('GPU matrix data differs from the submitted pose');
    }
    return slots;
  }
  return { write, writePacked, flush, verify,
    pickingMatrices() { return pickingMatrices ??= mesh.thinInstanceGetWorldMatrices(); } };
}
