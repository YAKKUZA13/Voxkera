import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { maxTypedQuads, type MeshBuffers } from './mesh-buffers.js';
import { MAX_OUTPUT_BYTES } from './meshing-protocol.js';

const PAGE_BYTES = 4096;
type Data = Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
const attributes = [VertexBuffer.PositionKind, VertexBuffer.NormalKind, VertexBuffer.ColorKind] as const;
const components = [12, 12, 16, 6] as const;
const arrays = (mesh: MeshBuffers) => [mesh.positions, mesh.normals, mesh.colors, mesh.indices] as const;

export type RangeSlot = { mesh: Mesh; data: readonly Data[]; capacity: number; bytes: number };
type RangeUpload = { buffer: WebGLBuffer; destination: Data; first: number; data: Data };

function capacityFor(geometry: MeshBuffers) {
  const quads = geometry.materialIds.length;
  const limit = geometry.indices.BYTES_PER_ELEMENT === 2 ? 16384 : maxTypedQuads(MAX_OUTPUT_BYTES);
  return Math.min(limit, Math.ceil(quads * 1.25));
}

export function rangeAllocationBytes(geometry: MeshBuffers) {
  return capacityFor(geometry) * (40 * 4 + 6 * geometry.indices.BYTES_PER_ELEMENT);
}

export function createRangeSlot(mesh: Mesh, geometry: MeshBuffers): RangeSlot {
  const capacity = capacityFor(geometry);
  const data = new VertexData();
  const buffers = [new Float32Array(capacity * 12), new Float32Array(capacity * 12), new Float32Array(capacity * 16),
    geometry.indices.BYTES_PER_ELEMENT === 2 ? new Uint16Array(capacity * 6) : new Uint32Array(capacity * 6)] as const;
  arrays(geometry).forEach((source, i) => buffers[i].set(source));
  [data.positions, data.normals, data.colors, data.indices] = buffers;
  data.applyToMesh(mesh, true);
  mesh.useVertexColors = true;
  mesh.hasVertexAlpha = false;
  const slot = { mesh, data: buffers, capacity, bytes: rangeAllocationBytes(geometry) };
  finishRangeSlot(slot, geometry);
  return slot;
}

export function canReuseRangeSlot(slot: RangeSlot, geometry: MeshBuffers) {
  return slot.capacity >= geometry.materialIds.length && slot.data[3].BYTES_PER_ELEMENT === geometry.indices.BYTES_PER_ELEMENT;
}

export function terrainGpuBuffers(mesh: Mesh) {
  return [...attributes.map(kind => mesh.getVertexBuffer(kind)?.getBuffer()?.underlyingResource),
    mesh.geometry?.getIndexBuffer()?.underlyingResource] as (WebGLBuffer | undefined)[];
}

function words(data: Data) {
  return data.BYTES_PER_ELEMENT === 2 ? new Uint16Array(data.buffer, data.byteOffset, data.length)
    : new Uint32Array(data.buffer, data.byteOffset, data.length);
}

export function* dirtyRanges(before: Data, after: Data, maxBytes: number) {
  const previous = words(before), next = words(after);
  const page = PAGE_BYTES / after.BYTES_PER_ELEMENT;
  const maxElements = Math.floor(maxBytes / after.BYTES_PER_ELEMENT);
  if (maxElements < page || previous.length < next.length || before.BYTES_PER_ELEMENT !== after.BYTES_PER_ELEMENT) {
    throw new RangeError('Invalid terrain range capacity or upload budget');
  }
  let first = -1, last = 0;
  for (let start = 0; start < next.length; start += page) {
    const end = Math.min(start + page, next.length);
    let offset = start;
    while (offset < end && previous[offset] === next[offset]) offset++;
    if (offset === end || (first !== -1 && end - first > maxElements)) {
      if (first !== -1) yield [first, last] as const;
      first = -1;
    }
    if (offset < end) {
      if (first === -1) first = start;
      last = end;
    }
  }
  if (first !== -1) yield [first, last] as const;
}

export function* rangeUploads(slot: RangeSlot, geometry: MeshBuffers, budget: number): Generator<RangeUpload> {
  if (!canReuseRangeSlot(slot, geometry)) throw new Error('Terrain upload exceeds the inactive slot capacity');
  const buffers = terrainGpuBuffers(slot.mesh);
  const source = arrays(geometry);
  for (const [index, destination] of slot.data.entries()) {
    const buffer = buffers[index];
    if (!buffer) throw new Error('Missing terrain GPU buffer');
    for (const [first, end] of dirtyRanges(destination, source[index], budget)) {
      const data = source[index].subarray(first, end);
      yield { buffer, destination, first, data };
    }
  }
}

export function submitRange(gl: WebGL2RenderingContext, range: RangeUpload) {
  // COPY_WRITE_BUFFER leaves the vertex array and Babylon's cached bindings alone.
  gl.bindBuffer(gl.COPY_WRITE_BUFFER, range.buffer);
  try { gl.bufferSubData(gl.COPY_WRITE_BUFFER, range.first * range.data.BYTES_PER_ELEMENT, range.data); }
  finally { gl.bindBuffer(gl.COPY_WRITE_BUFFER, null); }
  range.destination.set(range.data, range.first);
}

export function finishRangeSlot({ mesh, data }: RangeSlot, geometry: MeshBuffers) {
  const { min, max } = geometry.bounds;
  const bounds = new BoundingInfo(Vector3.FromArray(min), Vector3.FromArray(max));
  mesh.setBoundingInfo(bounds);
  const [submesh] = mesh.subMeshes;
  submesh.verticesCount = geometry.positions.length / 3;
  submesh.indexCount = geometry.indices.length;
  submesh.setBoundingInfo(bounds);
  if (mesh.geometry?.getIndexBuffer()?.is32Bits !== (data[3].BYTES_PER_ELEMENT === 4)) {
    throw new Error('Terrain range slot changed index width');
  }
}

export function verifyGpuMesh(gl: WebGL2RenderingContext, mesh: Mesh, geometry: MeshBuffers) {
  const buffers = terrainGpuBuffers(mesh);
  for (const [index, source] of arrays(geometry).entries()) {
    const buffer = buffers[index];
    if (!buffer || source.length !== geometry.materialIds.length * components[index]) throw new Error('Incomplete terrain GPU mesh');
    const bytes = new Uint8Array(source.byteLength);
    gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
    try { gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, bytes); }
    finally { gl.bindBuffer(gl.COPY_READ_BUFFER, null); }
    const expected = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    if (bytes.some((value, i) => value !== expected[i])) throw new Error(`Terrain GPU bytes differ for attribute ${index}`);
  }
  if (mesh.subMeshes[0].indexCount !== geometry.indices.length) throw new Error('Terrain GPU draw length differs');
}
