import type { GreedyGeometry } from './types.js';

export interface VoxelMaterialRange {
  material: number;
  indexStart: number;
  indexCount: number;
}

/** Stable index partition for opaque surface labels. Geometry and occupancy stay shared. */
export function partitionVoxelMaterials(geometry: GreedyGeometry): { indices: number[]; ranges: VoxelMaterialRange[] } {
  return partition(geometry, new Array<number>(geometry.indices.length), false);
}

/** Writes directly to owned transport indices, with optional Babylon triangle winding. */
export function packVoxelMaterialIndices(geometry: GreedyGeometry, reverseWinding = false,
  target?: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) {
  const wide = geometry.positions.length / 3 > 65536;
  const indices = target ?? (wide ? new Uint32Array(geometry.indices.length) : new Uint16Array(geometry.indices.length));
  if (indices.length !== geometry.indices.length || (wide && indices.BYTES_PER_ELEMENT < 4)) {
    throw new RangeError('Prepared index storage does not fit the geometry');
  }
  return partition(geometry, indices, reverseWinding);
}

function partition<Indices extends number[] | Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>>(
  geometry: GreedyGeometry, indices: Indices, reverseWinding: boolean,
) {
  const quadCount = geometry.indices.length / 6;
  if (!Number.isInteger(quadCount) || (geometry.materialIds && geometry.materialIds.length !== quadCount)) {
    throw new Error('material labels must correspond to six-index quads');
  }
  const counts = new Map<number, number>();
  for (let quad = 0; quad < quadCount; quad++) {
    const id = geometry.materialIds?.[quad] ?? 0;
    if (!Number.isInteger(id) || id < 0 || id > 65535) throw new Error('invalid material id');
    counts.set(id, (counts.get(id) ?? 0) + 6);
  }
  const ranges: VoxelMaterialRange[] = [];
  const offsets = new Map<number, number>();
  let start = 0;
  for (const id of [...counts.keys()].sort((a, b) => a - b)) {
    const indexCount = counts.get(id)!;
    ranges.push({ material: id, indexStart: start, indexCount });
    offsets.set(id, start);
    start += indexCount;
  }
  for (let quad = 0; quad < quadCount; quad++) {
    const id = geometry.materialIds?.[quad] ?? 0;
    const offset = offsets.get(id)!;
    for (let i = 0; i < 6; i += 3) {
      indices[offset + i] = geometry.indices[quad * 6 + i]!;
      indices[offset + i + 1] = geometry.indices[quad * 6 + i + (reverseWinding ? 2 : 1)]!;
      indices[offset + i + 2] = geometry.indices[quad * 6 + i + (reverseWinding ? 1 : 2)]!;
    }
    offsets.set(id, offset + 6);
  }
  return { indices, ranges };
}
