import type { RGB, Voxel } from './types.js';
import { colorKeyOf, isAccentColor } from './voxel-helpers.js';

export type Cell = { color: RGB; material: number; mergeBase: number; accent: boolean };
export type CellLookup = (x: number, y: number, z: number) => Cell | undefined;
export type Coordinates = [number, number, number];

function roundedCoordinate(value: number) {
  const cell = Math.round(value) || 0;
  // Both integer neighbours and half-integer vertices must be exactly representable.
  if (!Number.isFinite(value) || Math.abs(cell) >= 2 ** 52) {
    throw new RangeError('voxel coordinates must support exact half-integer vertices');
  }
  return cell;
}

export function voxelBounds(voxels: readonly Voxel[]) {
  const min: Coordinates = [Infinity, Infinity, Infinity], max: Coordinates = [-Infinity, -Infinity, -Infinity];
  let hasMaterials = false;
  for (const voxel of voxels) {
    if (voxel.sx !== 1 || voxel.sy !== 1 || voxel.sz !== 1) {
      throw new Error(
        `computeGreedyGeometry: non-unit voxel at (${voxel.x},${voxel.y},${voxel.z}) ` +
        `size (${voxel.sx},${voxel.sy},${voxel.sz}). Use the naive builder for non-unit voxels instead.`,
      );
    }
    const material = voxel.material ?? 0;
    if (!Number.isInteger(material) || material < 0 || material > 65535) {
      throw new Error('voxel material id must be an integer in [0, 65535]');
    }
    hasMaterials ||= voxel.material !== undefined;
    const x = roundedCoordinate(voxel.x), y = roundedCoordinate(voxel.y), z = roundedCoordinate(voxel.z);
    min[0] = Math.min(min[0], x); max[0] = Math.max(max[0], x);
    min[1] = Math.min(min[1], y); max[1] = Math.max(max[1], y);
    min[2] = Math.min(min[2], z); max[2] = Math.max(max[2], z);
  }
  const size: Coordinates = [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
  return { min, max, size, volume: voxels.length ? size[0] * size[1] * size[2] : 0, hasMaterials };
}

export type VoxelBounds = ReturnType<typeof voxelBounds>;

export function makeCell(color: RGB, material: number): Cell {
  // 24 colour bits, 16 material bits, then two AO bits and one sign bit.
  return { color, material, mergeBase: (colorKeyOf(color) * 65536 + material) * 8, accent: isAccentColor(color) };
}

export function mapField(voxels: readonly Voxel[], bounds: VoxelBounds) {
  const cells = new Map<number | string, Cell>();
  const [minX, minY, minZ] = bounds.min;
  const [width, height, depth] = bounds.size;
  const keyOf = Number.isSafeInteger(bounds.volume) && bounds.volume > 0
    ? (x: number, y: number, z: number) => {
      const dx = x - minX, dy = y - minY, dz = z - minZ;
      if (dx >= 0 && dx < width && dy >= 0 && dy < height && dz >= 0 && dz < depth &&
          Number.isInteger(dx) && Number.isInteger(dy) && Number.isInteger(dz)) {
        return dx + width * (dy + height * dz);
      }
      return `${x},${y},${z}`;
    }
    : (x: number, y: number, z: number) => `${x},${y},${z}`;
  for (const { x, y, z, color, material } of voxels) {
    cells.set(keyOf(Math.round(x), Math.round(y), Math.round(z)), makeCell(color, material ?? 0));
  }
  return {
    get: (x: number, y: number, z: number) => cells.get(keyOf(x, y, z)),
    set(x: number, y: number, z: number, cell: Pick<Cell, 'color' | 'material'> | undefined) {
      const key = keyOf(x, y, z);
      if (cell) cells.set(key, makeCell(cell.color, cell.material));
      else cells.delete(key);
    },
    stats: () => ({ typedBytes: 0, buildTypedBytes: 0, typedAllocations: 0, entries: cells.size, idBytes: 0 }),
  };
}
