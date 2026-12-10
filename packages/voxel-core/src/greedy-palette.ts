import { makeCell, mapField, type Cell, type VoxelBounds } from './greedy-field.js';
import type { RGB, Voxel } from './types.js';

type PaletteIds = Uint8Array | Uint16Array | Uint32Array;
export type DenseKernelInput = { cells: PaletteIds; metadata: Float64Array; size: VoxelBounds['size']; flat: boolean };
type Addressing = { length: number; offset: (x: number, y: number, z: number) => number };

export function paletteIds(length: number, maxId: number): PaletteIds {
  if (maxId <= 0xff) return new Uint8Array(length);
  if (maxId <= 0xffff) return new Uint16Array(length);
  return new Uint32Array(length);
}

function colorComponent(value: number) { return Object.is(value, -0) ? '-0' : String(value); }

export function indexPalette(voxels: readonly Voxel[]) {
  const cells: (Cell | undefined)[] = [undefined]; // ID zero always means empty.
  const byValue = new Map<string, number>();
  const register = (color: RGB, material: number) => {
    // Keep the original f64 color. The quantized merge key cannot identify an albedo.
    const signature = `${colorComponent(color[0])},${colorComponent(color[1])},${colorComponent(color[2])},${colorComponent(material)}`;
    const prior = byValue.get(signature);
    if (prior !== undefined) return prior;
    const id = cells.length;
    cells.push(makeCell(color, material));
    byValue.set(signature, id);
    return id;
  };
  const ids = new Uint32Array(voxels.length);
  const recent = new WeakMap<RGB, { material: number; id: number }>();
  for (const [i, voxel] of voxels.entries()) {
    const material = voxel.material ?? 0;
    const prior = recent.get(voxel.color);
    if (prior && Object.is(prior.material, material)) ids[i] = prior.id;
    else {
      const id = register(voxel.color, material);
      ids[i] = id;
      recent.set(voxel.color, { material, id });
    }
  }
  return { cells, ids, register };
}

export function denseField(voxels: readonly Voxel[], bounds: VoxelBounds,
  options: { occupancy?: boolean; address?: Addressing } = {}) {
  const { cells, ids, register } = indexPalette(voxels);
  const [minX, minY, minZ] = bounds.min, [sx, sy, sz] = bounds.size;
  const { length, offset } = options.address ?? { length: bounds.volume, offset: (x, y, z) => x + sx * (y + sy * z) };
  const index = (x: number, y: number, z: number) => {
    const dx = x - minX, dy = y - minY, dz = z - minZ;
    return dx >= 0 && dx < sx && dy >= 0 && dy < sy && dz >= 0 && dz < sz ? offset(dx, dy, dz) : -1;
  };
  let grid = paletteIds(length, cells.length - 1);
  const occupied = options.occupancy ? new Uint32Array(Math.ceil(length / 32)) : undefined;
  let typedAllocations = occupied ? 3 : 2;
  let buildTypedBytes = grid.byteLength + ids.byteLength + (occupied?.byteLength ?? 0);
  function write(position: number, id: number) {
    grid[position] = id;
    if (occupied) {
      const bit = 1 << (position & 31);
      if (id) occupied[position >>> 5] |= bit;
      else occupied[position >>> 5] &= ~bit;
    }
  }
  for (const [i, { x, y, z }] of voxels.entries()) write(index(Math.round(x), Math.round(y), Math.round(z)), ids[i]);
  function get(x: number, y: number, z: number) {
    const slot = index(x, y, z);
    return slot < 0 || (occupied && !(occupied[slot >>> 5] & (1 << (slot & 31)))) ? undefined : cells[grid[slot]];
  }
  return {
    get,
    kernelInput(flat: boolean): DenseKernelInput {
      // The exact 40-bit merge identity fits in f64. The low bit records accent.
      return { cells: grid, metadata: Float64Array.from(cells, cell => cell ? cell.mergeBase + Number(cell.accent) : 0),
        size: bounds.size, flat };
    },
    set(x: number, y: number, z: number, cell: Pick<Cell, 'color' | 'material'> | undefined) {
      const slot = index(x, y, z);
      if (slot < 0) throw new RangeError('Voxel edit outside dense field');
      const id = cell ? register(cell.color, cell.material) : 0;
      if ((grid.BYTES_PER_ELEMENT === 1 && id > 0xff) || (grid.BYTES_PER_ELEMENT === 2 && id > 0xffff)) {
        const widened = paletteIds(length, id);
        widened.set(grid);
        grid = widened;
        typedAllocations++;
        buildTypedBytes += grid.byteLength;
      }
      write(slot, id);
    },
    stats: () => ({ typedBytes: grid.byteLength + (occupied?.byteLength ?? 0), buildTypedBytes, typedAllocations,
      entries: cells.length - 1, idBytes: grid.BYTES_PER_ELEMENT }),
  };
}

export function hybridField(voxels: readonly Voxel[], bounds: VoxelBounds) {
  // Limit cost for sparse or distant scenes while keeping common chunk and model volumes contiguous.
  return prefersDense(voxels.length, bounds) ? denseField(voxels, bounds) : mapField(voxels, bounds);
}

export function prefersDense(count: number, bounds: VoxelBounds) {
  return bounds.volume <= 128 ** 3 && bounds.volume <= count * 8;
}
