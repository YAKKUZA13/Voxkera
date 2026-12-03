import type { GreedyGeometry } from '@voxkera/voxel-core';

export type TerrainGeometry = GreedyGeometry & { materialIds: number[] };

// Keep the full precision of the scalar mesh across the boundary. Babylon
// converts vertex attributes and indices to GPU buffers in the same path.
const layout = [
  ['positions', 12], ['normals', 12], ['colors', 16], ['indices', 6], ['materialIds', 1],
] as const;
export const wordsPerQuad = layout.reduce((size, [, words]) => size + words, 0);

export function packMesh(mesh: TerrainGeometry) {
  const quads = mesh.materialIds.length;
  const packed = new Float64Array(quads * wordsPerQuad);
  let offset = 0;
  for (const [field, words] of layout) {
    if (mesh[field].length !== quads * words) throw new Error(`Invalid terrain mesh length for ${field}`);
    packed.set(mesh[field], offset);
    offset += mesh[field].length;
  }
  return packed;
}

export function unpackMesh(buffer: ArrayBuffer, maxQuads: number): TerrainGeometry {
  const quads = buffer.byteLength / (Float64Array.BYTES_PER_ELEMENT * wordsPerQuad);
  if (!Number.isInteger(quads) || quads > maxQuads) throw new Error('Invalid terrain mesh payload length');
  const geometry: TerrainGeometry = { positions: [], normals: [], colors: [], indices: [], materialIds: [] };
  const packed = new Float64Array(buffer);
  let offset = 0;
  for (const [field, words] of layout) {
    const length = quads * words;
    geometry[field] = Array.from(packed.subarray(offset, offset + length));
    offset += length;
  }
  return geometry;
}
