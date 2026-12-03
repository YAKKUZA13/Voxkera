import type { TerrainGeometry } from './mesh-payload.js';
import type { Point } from './world.js';

const MAGIC = 0x564f5801;
const HEADER_BYTES = 64;

export type Bounds = { min: Point; max: Point };
export type MeshBuffers = {
  buffer: ArrayBuffer;
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  colors: Float32Array<ArrayBuffer>;
  indices: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
  materialIds: Uint16Array<ArrayBuffer>;
  bounds: Bounds;
};
export type TerrainMesh = TerrainGeometry | MeshBuffers;

export function isMeshBuffers(mesh: TerrainMesh): mesh is MeshBuffers {
  return 'buffer' in mesh;
}

function layout(quads: number) {
  const indexBytes = quads * 4 <= 0x10000 ? 2 : 4;
  const positions = HEADER_BYTES;
  const normals = positions + quads * 12 * 4;
  const colors = normals + quads * 12 * 4;
  const indices = colors + quads * 16 * 4;
  const materials = indices + quads * 6 * indexBytes;
  return { indexBytes, positions, normals, colors, indices, materials, bytes: materials + quads * 2 };
}

export function meshBufferBytes(quads: number) { return layout(quads).bytes; }
export function maxTypedQuads(bytes: number) { return Math.floor((bytes - HEADER_BYTES) / (40 * 4 + 6 * 4 + 2)); }

function views(buffer: ArrayBuffer, quads: number, offsets: ReturnType<typeof layout>): MeshBuffers {
  const header = new Float32Array(buffer, 36, 6);
  return {
    buffer,
    positions: new Float32Array(buffer, offsets.positions, quads * 12),
    normals: new Float32Array(buffer, offsets.normals, quads * 12),
    colors: new Float32Array(buffer, offsets.colors, quads * 16),
    indices: offsets.indexBytes === 2 ? new Uint16Array(buffer, offsets.indices, quads * 6) : new Uint32Array(buffer, offsets.indices, quads * 6),
    materialIds: new Uint16Array(buffer, offsets.materials, quads),
    bounds: { min: [header[0], header[1], header[2]], max: [header[3], header[4], header[5]] },
  };
}

export function allocateMeshBuffers(quads: number) {
  const offsets = layout(quads);
  const buffer = new ArrayBuffer(offsets.bytes);
  new Uint32Array(buffer, 0, 9).set([
    MAGIC, quads, offsets.indexBytes, offsets.positions, offsets.normals, offsets.colors,
    offsets.indices, offsets.materials, offsets.bytes,
  ]);
  return views(buffer, quads, offsets);
}

export function meshBounds(positions: ArrayLike<number>): Bounds {
  if (!positions.length) return { min: [0, 0, 0], max: [0, 0, 0] };
  const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis++) {
      const value = positions[i + axis];
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
  }
  return { min, max };
}

export function sealMeshBuffers(mesh: MeshBuffers, bounds = meshBounds(mesh.positions)): MeshBuffers {
  const header = new Float32Array(mesh.buffer, 36, 6);
  header.set(bounds.min);
  header.set(bounds.max, 3);
  mesh.bounds = { min: [header[0], header[1], header[2]], max: [header[3], header[4], header[5]] };
  return mesh;
}

export function readMeshBuffers(buffer: ArrayBuffer, maxQuads: number): MeshBuffers {
  if (buffer.byteLength < HEADER_BYTES) throw new Error('Invalid terrain mesh header length');
  const [magic, quads, width, pos, normal, color, index, material, bytes] = new Uint32Array(buffer, 0, 9);
  if (magic !== MAGIC || quads > maxQuads) throw new Error('Invalid terrain mesh header');
  const offsets = layout(quads);
  if (width !== offsets.indexBytes || pos !== offsets.positions || normal !== offsets.normals ||
    color !== offsets.colors || index !== offsets.indices || material !== offsets.materials ||
    bytes !== offsets.bytes || bytes !== buffer.byteLength) throw new Error('Invalid terrain mesh layout');
  const mesh = views(buffer, quads, offsets);
  const vertexCount = quads * 4;
  for (let i = 0; i < mesh.indices.length; i++) {
    if (mesh.indices[i] >= vertexCount) throw new Error('Invalid terrain mesh index');
  }
  const actual = meshBounds(mesh.positions);
  for (let axis = 0; axis < 3; axis++) {
    if (!Number.isFinite(actual.min[axis]) || !Number.isFinite(actual.max[axis]) ||
      mesh.bounds.min[axis] !== actual.min[axis] || mesh.bounds.max[axis] !== actual.max[axis]) {
      throw new Error('Invalid terrain mesh bounds');
    }
  }
  return mesh;
}

export function packMeshBuffers(source: TerrainGeometry): MeshBuffers {
  const mesh = allocateMeshBuffers(source.materialIds.length);
  if (source.positions.length !== mesh.positions.length || source.normals.length !== mesh.normals.length ||
    source.colors.length !== mesh.colors.length || source.indices.length !== mesh.indices.length) {
    throw new Error('Invalid terrain mesh attributes');
  }
  mesh.positions.set(source.positions);
  mesh.normals.set(source.normals);
  mesh.colors.set(source.colors);
  mesh.materialIds.set(source.materialIds);
  // The transported index order is the native Babylon winding.
  const vertexCount = mesh.positions.length / 3;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = source.indices[i], b = source.indices[i + 1], c = source.indices[i + 2];
    if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c) ||
      a < 0 || b < 0 || c < 0 || a >= vertexCount || b >= vertexCount || c >= vertexCount) {
      throw new Error('Invalid terrain mesh index before packing');
    }
    mesh.indices[i] = a;
    mesh.indices[i + 1] = c;
    mesh.indices[i + 2] = b;
  }
  return sealMeshBuffers(mesh);
}
