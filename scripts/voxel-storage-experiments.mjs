import assert from 'node:assert/strict';
import { denseField, hybridField, indexPalette, paletteIds } from '../packages/voxel-core/dist/greedy-palette.js';
import { percentiles, seed } from './greedy-fixtures.mjs';

function mortonField(voxels, bounds) {
  const side = 2 ** Math.ceil(Math.log2(Math.max(...bounds.size)));
  const spread = new Uint32Array(side);
  for (let i = 1; i < side; i++) spread[i] = (spread[i >>> 1] << 3) | (i & 1);
  const field = denseField(voxels, bounds, { address: {
    length: side ** 3, offset: (x, y, z) => spread[x] | (spread[y] << 1) | (spread[z] << 2),
  } });
  return { ...field, stats() {
    const stats = field.stats();
    return { ...stats, typedBytes: stats.typedBytes + spread.byteLength, buildTypedBytes: stats.buildTypedBytes + spread.byteLength,
      typedAllocations: stats.typedAllocations + 1 };
  } };
}

function chunkedField(voxels) {
  const tileSize = 8, tileVolume = tileSize ** 3;
  const { cells, ids, register } = indexPalette(voxels);
  const tiles = new Map();
  let idBytes = cells.length - 1 <= 255 ? 1 : cells.length - 1 <= 65535 ? 2 : 4;
  let typedAllocations = 1, buildTypedBytes = ids.byteLength;
  const tileKey = (x, y, z) => `${Math.floor(x / tileSize)},${Math.floor(y / tileSize)},${Math.floor(z / tileSize)}`;
  const indexInTile = (x, y, z) => (x & 7) + tileSize * ((y & 7) + tileSize * (z & 7));
  function write(x, y, z, id) {
    const key = tileKey(x, y, z);
    let tile = tiles.get(key);
    if (!tile && id) {
      tile = paletteIds(tileVolume, cells.length - 1);
      tiles.set(key, tile);
      typedAllocations++;
      buildTypedBytes += tile.byteLength;
    }
    if (tile) tile[indexInTile(x, y, z)] = id;
  }
  for (const [i, { x, y, z }] of voxels.entries()) write(Math.round(x), Math.round(y), Math.round(z), ids[i]);
  return {
    get(x, y, z) {
      return cells[tiles.get(tileKey(x, y, z))?.[indexInTile(x, y, z)] ?? 0];
    },
    set(x, y, z, cell) {
      const id = cell ? register(cell.color, cell.material) : 0;
      if ((idBytes === 1 && id > 255) || (idBytes === 2 && id > 65535)) {
        idBytes *= 2;
        for (const [key, tile] of tiles) {
          const widened = paletteIds(tileVolume, id);
          widened.set(tile);
          tiles.set(key, widened);
          typedAllocations++;
          buildTypedBytes += widened.byteLength;
        }
      }
      write(x, y, z, id);
    },
    stats: () => ({ typedBytes: tiles.size * tileVolume * idBytes, buildTypedBytes, typedAllocations, entries: cells.length - 1, idBytes }),
  };
}

export const storageFields = {
  dense: denseField,
  bitset: (voxels, bounds) => denseField(voxels, bounds, { occupancy: true }),
  chunked: chunkedField,
  morton: mortonField,
  hybrid: hybridField,
};

function permutation(count) {
  let state = seed;
  const ids = Uint32Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const j = (state >>> 0) % (i + 1);
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

export function addressingProbes(voxels) {
  const stride = Math.max(1, Math.floor(voxels.length / 1024));
  const points = voxels.filter((_, i) => i % stride === 0);
  return { points, order: permutation(points.length) };
}

export function scanNeighbors(field, { points, order }, random) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const { x, y, z } = points[random ? order[i] : i];
    for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const neighbor = field.get(x + dx, y + dy, z + dz);
      if (neighbor) sum += neighbor.material + 1;
    }
  }
  return sum;
}

export function updateVoxels(field, { points, order }) {
  let checksum = 0;
  for (const i of order) {
    const { x, y, z } = points[i];
    const current = field.get(x, y, z);
    field.set(x, y, z, undefined);
    if (field.get(x, y, z)) throw new Error('Voxel removal left an occupied cell');
    field.set(x, y, z, current);
    if (current) checksum += field.get(x, y, z).material + 1;
  }
  return checksum;
}

export function layoutComparison(blocks, smoke) {
  const layouts = ['aos', 'soa', 4, 8, 16, 32, 64, 128], results = {};
  for (const count of smoke ? [4096] : [16384, 262144]) {
    const order = permutation(count);
    const resultsByLayout = Object.fromEntries(layouts.map(layout => [layout, { sequential: [], random: [] }]));
    for (let block = 0; block < blocks; block++) {
      for (let i = 0; i < layouts.length; i++) {
        const layout = layouts[(i + block) % layouts.length];
        const width = layout === 'aos' ? 1 : layout === 'soa' ? count : layout;
        const data = new Float64Array(count * 4);
        const cell = i => Math.floor(i / width) * width * 4 + i % width;
        for (let id = 0; id < count; id++) {
          const offset = cell(id);
          data[offset] = id % 64;
          data[offset + width] = id % 32;
          data[offset + 2 * width] = id % 16;
          data[offset + 3 * width] = id % 8;
        }
        function sequential() {
          let sum = 0;
          for (let id = 0; id < count; id++) sum += data[cell(id) + 3 * width];
          return sum;
        }
        function random() {
          let sum = 0;
          for (const id of order) {
            const offset = cell(id);
            data[offset] += 1;
            data[offset + width] += 2;
            data[offset + 2 * width] += 3;
            data[offset + 3 * width] += 4;
            sum += data[offset] + data[offset + width] + data[offset + 2 * width] + data[offset + 3 * width];
          }
          return sum;
        }
        for (let pass = 0; pass <= 6; pass++) {
          const startedAt = performance.now(), material = sequential(), afterScan = performance.now();
          const cells = random(), elapsed = performance.now() - afterScan;
          assert.equal(material, count * (3.5 + 4 * pass));
          assert.equal(cells, count * (68 + 10 * pass));
          if (pass) {
            resultsByLayout[layout].sequential.push(afterScan - startedAt);
            resultsByLayout[layout].random.push(elapsed);
          }
        }
      }
    }
    results[count] = Object.fromEntries(Object.entries(resultsByLayout).map(([layout, trials]) => [layout, {
      bytesPerVoxel: 32, sequential: percentiles(trials.sequential), random: percentiles(trials.random), trials,
    }]));
  }
  return results;
}
