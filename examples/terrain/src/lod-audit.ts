import { traverseVoxelGrid, type VoxelRay, type VoxelTraversalTiePolicy } from '@voxkera/voxel-core';
import { auditSurface } from './audit.js';
import { coarsenHalo, lodCollar, type LodStep } from './lod-grid.js';
import type { TerrainMesh } from './mesh-buffers.js';
import type { World } from './world.js';

/** Queries the voxel world used by editing, independently of the visible mesh tier. */
export function terrainHit(world: Pick<World, 'width' | 'side' | 'depth' | 'read'>, ray: VoxelRay,
  tiePolicy: VoxelTraversalTiePolicy, end = Infinity) {
  const cells = traverseVoxelGrid(ray, { min: [0, 0, 0], max: [world.width - 1, world.side - 1, world.depth - 1] }, { tiePolicy });
  for (const cell of cells) {
    if (cell.t > end) break;
    const material = world.read(cell.x, cell.y, cell.z);
    if (material) return { ...cell, material };
  }
  return null;
}

/** Reconstruct the represented world independently of the emitted faces. */
export function auditLod(world: World, meshes: ReadonlyMap<number, TerrainMesh>, distant: readonly number[], step?: LodStep) {
  const coarse = new Map<number, ReturnType<World['prepare']>>();
  let changedCells = 0, checkedCollar = 0;
  for (const id of distant) {
    if (!step) throw new Error('Distant terrain requires a sampling stride');
    const input = world.prepare(id), halo = coarsenHalo(input.halo, input.side, step);
    coarse.set(id, { ...input, halo });
    const width = input.side + 2;
    for (let z = -1; z <= input.side; z++) for (let y = -1; y <= input.side; y++) for (let x = -1; x <= input.side; x++) {
      const slot = x + 1 + width * (y + 1 + width * (z + 1));
      const inCollar = [x, y, z].some(value => value < lodCollar || value >= input.side - lodCollar);
      if (inCollar) checkedCollar++;
      if (halo[slot] === input.halo[slot]) continue;
      if (inCollar) throw new Error('LOD changed a seam or its AO halo');
      changedCells++;
    }
  }
  function read(x: number, y: number, z: number) {
    if (x < 0 || y < 0 || z < 0 || x >= world.width || y >= world.side || z >= world.depth) return 0;
    const input = coarse.get(world.regionAt(x, y, z));
    if (!input) return world.read(x, y, z);
    const [ox, oy, oz] = input.origin, stride = input.side + 2;
    return input.halo[x - ox + 1 + stride * (y - oy + 1 + stride * (z - oz + 1))];
  }
  const footprint = new Uint32Array(world.side + 1);
  let changedColumns = 0, maxHeightDelta = 0;
  for (let z = 0; z < world.depth; z++) for (let x = 0; x < world.width; x++) {
    let exact = world.side - 1, approximate = exact;
    while (exact >= 0 && !world.read(x, exact, z)) exact--;
    while (approximate >= 0 && !read(x, approximate, z)) approximate--;
    const difference = Math.abs(exact - approximate);
    footprint[difference]++;
    if (difference) changedColumns++;
    maxHeightDelta = Math.max(maxHeightDelta, difference);
  }
  return { ...auditSurface({ ...world, read }, meshes), distant: distant.length, checkedCollar, changedCells, changedColumns,
    maxHeightDelta, heightDifferenceCounts: [...footprint] };
}
