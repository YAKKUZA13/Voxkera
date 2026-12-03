import { computeGreedyGeometry, type GreedyGeometry, type Voxel } from '@voxkera/voxel-core';
import { colors, type Point, type World } from './world.js';

/** H11 ownership rule. Keep the occupied cell in this chunk and clip tangent extents. */
export function clipChunk(mesh: GreedyGeometry, origin: Point, side: number) {
  const output = { positions: [] as number[], normals: [] as number[], colors: [] as number[],
    indices: [] as number[], materialIds: [] as number[] };
  for (let quad = 0; quad * 12 < mesh.positions.length; quad++) {
    const position = quad * 12, color = quad * 16;
    const axis = mesh.normals[position] !== 0 ? 0 : mesh.normals[position + 1] !== 0 ? 1 : 2;
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const plane = mesh.positions[position + axis];
    const owner = plane - mesh.normals[position + axis] * .5;
    if (owner < origin[axis] || owner >= origin[axis] + side) continue;
    const u0 = Math.max(mesh.positions[position + u], origin[u] - .5);
    const u1 = Math.min(mesh.positions[position + 6 + u], origin[u] + side - .5);
    const v0 = Math.max(mesh.positions[position + v], origin[v] - .5);
    const v1 = Math.min(mesh.positions[position + 6 + v], origin[v] + side - .5);
    if (u0 >= u1 || v0 >= v1) continue;
    const base = output.positions.length / 3;
    const point: Point = [0, 0, 0];
    point[axis] = plane;
    for (let corner = 0; corner < 4; corner++) {
      point[u] = corner === 1 || corner === 2 ? u1 : u0;
      point[v] = corner >= 2 ? v1 : v0;
      output.positions.push(...point);
    }
    for (let i = 0; i < 12; i++) output.normals.push(mesh.normals[position + i]);
    // Greedy preserves non-uniform AO on unit quads, which never need clipping.
    for (let i = 0; i < 16; i++) output.colors.push(mesh.colors[color + i]);
    for (let i = 0; i < 6; i++) output.indices.push(base + mesh.indices[quad * 6 + i] - quad * 4);
    output.materialIds.push(mesh.materialIds![quad]);
  }
  return output;
}

export function prepareChunk(world: World, id: number) {
  const startedAt = performance.now();
  const input = world.prepare(id);
  return { input, chunk: id, coordinate: [input.origin[0] / input.side, 0, input.origin[2] / input.side],
    epoch: world.epoch, revision: world.versions[id], inputBytes: input.halo.byteLength, startedAt, haloMs: performance.now() - startedAt };
}

export type ChunkInput = ReturnType<World['prepare']>;

export function meshChunk({ origin, side, halo }: ChunkInput) {
  const startedAt = performance.now();
  const voxels: Voxel[] = [];
  let offset = 0;
  for (let z = -1; z <= side; z++) for (let y = -1; y <= side; y++) for (let x = -1; x <= side; x++) {
    const material = halo[offset++];
    if (material) voxels.push({ x: origin[0] + x, y, z: origin[2] + z, sx: 1, sy: 1, sz: 1, material, color: colors[material] });
  }
  const unpackedAt = performance.now();
  const greedy = computeGreedyGeometry(voxels, false);
  const meshedAt = performance.now();
  const geometry = clipChunk(greedy, origin, side);
  return { geometry, work: { inputVoxels: voxels.length, voxelMs: unpackedAt - startedAt,
    meshMs: meshedAt - unpackedAt, clipMs: performance.now() - meshedAt } };
}
