import type { RGB } from '@voxkera/voxel-core';

export type Point = [number, number, number];
export const fixtures = ['empty', 'solid', 'checkerboard', 'mixed'] as const;
export type Fixture = typeof fixtures[number] | 'sparse';
export type ChunkSide = 16 | 32 | 64;
export const columns = 4;
export const rows = 2;
export const chunkIds = Array.from({ length: columns * rows }, (_, id) => id);
export const colors: RGB[] = [[0, 0, 0], [0.42, 0.51, 0.63], [0.31, 0.45, 0.32], [0.58, 0.44, 0.28]];

function hash(x: number, z: number, seed: number) {
  let bits = Math.imul(x + seed, 0x85ebca6b) ^ Math.imul(z + seed, 0xc2b2ae35);
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
  return (bits ^ (bits >>> 15)) >>> 0;
}

export function makeWorld(side: ChunkSide, fixture: Fixture, seed: number, count = chunkIds.length) {
  const width = columns * side, depth = Math.max(rows, Math.ceil(count / columns)) * side;
  const cells = new Uint8Array(width * side * depth);
  const ids = Array.from({ length: count }, (_, id) => id);
  const versions = new Uint32Array(count).fill(1);
  const inside = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < width && y < side && z < depth;
  const index = (x: number, y: number, z: number) => x + width * (y + side * z);
  const read = (x: number, y: number, z: number) => inside(x, y, z) ? cells[index(x, y, z)] : 0;
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      if (Math.floor(x / side) + columns * Math.floor(z / side) >= count) continue;
      const hill = (side >> 1) + (hash(x >> 2, z >> 2, seed) % 9) - 4;
      const top = fixture === 'sparse' ? 1 + hash(x >> 2, z >> 2, seed) % 4 : side;
      for (let y = 0; y < top; y++) {
        let material = 0;
        if (fixture === 'solid') material = 1;
        if (fixture === 'checkerboard' && (x + y + z) % 2 === 0) material = 1;
        if (fixture === 'sparse') material = y === top - 1 ? 2 : 1;
        if (fixture === 'mixed' && y <= hill) {
          const cavity = y > 2 && y < hill - 2 && hash(x + y * 137, z, seed) % 17 === 0;
          if (!cavity) material = y === hill ? 2 : y > hill - 3 ? 3 : 1;
        }
        cells[index(x, y, z)] = material;
      }
    }
  }

  const column = (x: number) => Math.floor(x / side);
  const row = (z: number) => Math.floor(z / side);
  const origin = (id: number): Point => [(id % columns) * side, 0, Math.floor(id / columns) * side];
  const chunkAt = (x: number, z: number) => column(x) + columns * row(z);
  let epoch = 0;
  return {
    side, width, depth, seed, fixture, ids, read, cells, versions, origin,
    get epoch() { return epoch; },
    prepare(id: number) {
      const start = origin(id);
      const halo = new Uint8Array((side + 2) ** 3);
      let offset = 0;
      for (let z = -1; z <= side; z++) for (let y = -1; y <= side; y++) for (let x = -1; x <= side; x++) {
        halo[offset++] = read(start[0] + x, y, start[2] + z);
      }
      return { origin: start, halo, side };
    },
    brush(points: readonly Point[]) {
      const owners = new Set<number>(), dirty = new Set<number>();
      const edits = points.map(([x, y, z]) => {
        if (!inside(x, y, z)) throw new RangeError('Outside terrain world');
        const from = read(x, y, z), to = from ? 0 : 2;
        cells[index(x, y, z)] = to;
        owners.add(chunkAt(x, z));
        // A cell contributes to every chunk whose one-cell halo covers it.
        for (let rz = row(Math.max(z - 1, 0)); rz <= row(Math.min(z + 1, depth - 1)); rz++) {
          for (let cx = column(Math.max(x - 1, 0)); cx <= column(Math.min(x + 1, width - 1)); cx++) {
            const id = cx + columns * rz;
            if (id < count) dirty.add(id);
          }
        }
        return { x, y, z, from, to };
      });
      for (const id of owners) versions[id]++;
      epoch++;
      return { edits, dirty: [...dirty].sort((a, b) => a - b) };
    },
  };
}
export type World = ReturnType<typeof makeWorld>;
