import type { RGB } from '@voxkera/voxel-core';

export type Point = [number, number, number];
export type TerrainEdit = { x: number; y: number; z: number; from: number; to: number };
export type MeshVersion = readonly (readonly [source: number, version: number])[];
export type MeshPlanes = [number[], number[], number[]];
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

export function makeWorld(side: ChunkSide, fixture: Fixture, seed: number, count = chunkIds.length,
  options: { regionSide?: number; trackPlanes?: boolean; columns?: number } = {}) {
  const worldColumns = options.columns ?? columns;
  if (!Number.isSafeInteger(worldColumns) || worldColumns < 1) throw new RangeError('Invalid terrain width');
  const width = worldColumns * side, depth = Math.max(rows, Math.ceil(count / worldColumns)) * side;
  const cells = new Uint8Array(width * side * depth);
  const inside = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < width && y < side && z < depth;
  const index = (x: number, y: number, z: number) => x + width * (y + side * z);
  const read = (x: number, y: number, z: number) => inside(x, y, z) ? cells[index(x, y, z)] : 0;
  const regionSide = options.regionSide ?? side;
  if (!Number.isInteger(regionSide) || regionSide < 1 || side % regionSide !== 0) throw new RangeError('Invalid terrain region size');
  const gridWidth = width / regionSide, gridHeight = side / regionSide, gridDepth = depth / regionSide;
  const regionCoordinate = (value: number) => Math.floor(value / regionSide);
  const regionId = (x: number, y: number, z: number) => x + gridWidth * (y + gridHeight * z);
  const regionAt = (x: number, y: number, z: number) => regionId(regionCoordinate(x), regionCoordinate(y), regionCoordinate(z));
  const occupiedCells = new Uint32Array(gridWidth * gridHeight * gridDepth);
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      if (Math.floor(x / side) + worldColumns * Math.floor(z / side) >= count) continue;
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
        if (material) occupiedCells[regionAt(x, y, z)]++;
      }
    }
  }

  const origin = (id: number): Point => [(id % gridWidth) * regionSide, (Math.floor(id / gridWidth) % gridHeight) * regionSide,
    Math.floor(id / (gridWidth * gridHeight)) * regionSide];
  const chunkAt = (x: number, z: number) => Math.floor(x / side) + worldColumns * Math.floor(z / side);
  const ids = Array.from({ length: gridWidth * gridHeight * gridDepth }, (_, id) => id).filter(id => {
    const [x, , z] = origin(id);
    return chunkAt(x, z) < count;
  });
  const active = new Set(ids);
  const versions = Array<number>(gridWidth * gridHeight * gridDepth).fill(1);
  const dependencies = new Map<number, Map<number, number>>();
  const planeVersions = new Map<number, Float64Array>();
  const planeStride = regionSide + 1;
  for (const id of ids) {
    const [x, y, z] = origin(id).map(regionCoordinate);
    const sources = new Map<number, number>();
    for (let rz = Math.max(z - 1, 0); rz <= Math.min(z + 1, gridDepth - 1); rz++) {
      for (let ry = Math.max(y - 1, 0); ry <= Math.min(y + 1, gridHeight - 1); ry++) {
        for (let rx = Math.max(x - 1, 0); rx <= Math.min(x + 1, gridWidth - 1); rx++) {
          const source = regionId(rx, ry, rz);
          if (active.has(source)) sources.set(source, 1);
        }
      }
    }
    dependencies.set(id, sources);
    if (options.trackPlanes) planeVersions.set(id, new Float64Array(3 * planeStride));
  }
  let epoch = 0;
  function apply(points: readonly Point[], material?: number) {
    if (material !== undefined && (!Number.isInteger(material) || material < 0 || material >= colors.length)) {
      throw new RangeError('Invalid terrain material');
    }
    const changes = new Map<number, TerrainEdit>();
    for (const [x, y, z] of points) {
      if (![x, y, z].every(Number.isInteger) || !inside(x, y, z) || chunkAt(x, z) >= count) {
        throw new RangeError('Outside terrain world');
      }
      const key = index(x, y, z);
      const previous = changes.get(key), from = previous?.from ?? cells[key];
      const to = material ?? ((previous?.to ?? from) ? 0 : 2);
      changes.set(key, { x, y, z, from, to });
    }
    const edits = [...changes.values()].filter(edit => edit.from !== edit.to);
    if (!edits.length) return { edits, dirty: [] as number[] };
    const owners = new Set(edits.map(({ x, y, z }) => regionAt(x, y, z)));
    for (const id of owners) versions[id]++;
    epoch++;
    const dirty = new Set<number>();
    for (const { x, y, z, from, to } of edits) {
      cells[index(x, y, z)] = to;
      const source = regionAt(x, y, z);
      occupiedCells[source] += Number(Boolean(to)) - Number(Boolean(from));
      // A stamp changes only if this source's contribution to the sampled halo changed.
      for (let rz = regionCoordinate(Math.max(z - 1, 0)); rz <= regionCoordinate(Math.min(z + 1, depth - 1)); rz++) {
        for (let ry = regionCoordinate(Math.max(y - 1, 0)); ry <= regionCoordinate(Math.min(y + 1, side - 1)); ry++) {
          for (let rx = regionCoordinate(Math.max(x - 1, 0)); rx <= regionCoordinate(Math.min(x + 1, width - 1)); rx++) {
            const id = regionId(rx, ry, rz), sources = dependencies.get(id);
            if (!sources) continue;
            sources.set(source, versions[source]);
            dirty.add(id);
            const planes = planeVersions.get(id);
            if (planes) {
              const cell = [x - rx * regionSide, y - ry * regionSide, z - rz * regionSide];
              for (let axis = 0; axis < 3; axis++) {
                for (let plane = Math.max(0, cell[axis]); plane <= Math.min(regionSide, cell[axis] + 1); plane++) {
                  planes[axis * planeStride + plane] = epoch;
                }
              }
            }
          }
        }
      }
    }
    return { edits, dirty: [...dirty].sort((a, b) => a - b) };
  }
  return {
    side, regionSide, width, depth, seed, fixture, ids, read, cells, versions, origin, regionAt,
    get epoch() { return epoch; },
    occupancy(id: number) { return occupiedCells[id] / regionSide ** 3; },
    meshVersion(id: number): MeshVersion { return [...dependencies.get(id)!]; },
    isCurrent(id: number, version: MeshVersion) {
      const sources = dependencies.get(id)!;
      return sources.size === version.length && version.every(([source, stamp]) => sources.get(source) === stamp);
    },
    dirtyPlanes(id: number, since: number): MeshPlanes | undefined {
      const stamps = planeVersions.get(id);
      if (!stamps) return undefined;
      const planes: MeshPlanes = [[], [], []];
      for (let axis = 0; axis < 3; axis++) {
        for (let plane = 0; plane < planeStride; plane++) {
          if (stamps[axis * planeStride + plane] > since) planes[axis].push(plane);
        }
      }
      return planes.some(axis => axis.length) ? planes : undefined;
    },
    prepare(id: number) {
      const start = origin(id);
      const halo = new Uint8Array((regionSide + 2) ** 3);
      let offset = 0;
      for (let z = -1; z <= regionSide; z++) for (let y = -1; y <= regionSide; y++) for (let x = -1; x <= regionSide; x++) {
        halo[offset++] = read(start[0] + x, start[1] + y, start[2] + z);
      }
      return { origin: start, halo, side: regionSide };
    },
    brush(points: readonly Point[]) { return apply(points); },
    paint(points: readonly Point[], material: number) { return apply(points, material); },
  };
}
export type World = ReturnType<typeof makeWorld>;
