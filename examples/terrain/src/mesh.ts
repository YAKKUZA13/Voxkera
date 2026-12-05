import { computeGreedyGeometry, type GreedyGeometry, type Voxel } from '@voxkera/voxel-core';
import { coarsenHalo, type LodStep } from './lod-grid.js';
import { colors, type MeshPlanes, type Point, type World } from './world.js';

type VisitQuad = (quad: number, axis: number, u: number, v: number, plane: number, u0: number, u1: number, v0: number, v1: number) => void;

/** H11 ownership rule. Keep the occupied cell in this chunk and clip tangent extents. */
export function visitClippedQuads(mesh: GreedyGeometry, origin: Point, side: number, visit: VisitQuad) {
  for (let quad = 0; quad * 12 < mesh.positions.length; quad++) {
    const position = quad * 12;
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
    visit(quad, axis, u, v, plane, u0, u1, v0, v1);
  }
}

export function clipChunk(mesh: GreedyGeometry, origin: Point, side: number) {
  const output = emptyGeometry();
  appendClipped(mesh, origin, side, output);
  return output;
}

function emptyGeometry() {
  return { positions: [] as number[], normals: [] as number[], colors: [] as number[],
    indices: [] as number[], materialIds: [] as number[] };
}

function appendClipped(mesh: GreedyGeometry, origin: Point, side: number, output: ReturnType<typeof emptyGeometry>,
  selectedAxis?: number, planes?: ReadonlySet<number>) {
  visitClippedQuads(mesh, origin, side, (quad, axis, u, v, plane, u0, u1, v0, v1) => {
    if (planes && (axis !== selectedAxis || !planes.has(plane - origin[axis] + .5))) return;
    const position = quad * 12, color = quad * 16;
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
  });
}

export function prepareChunk(world: World, id: number, planes?: MeshPlanes, lod?: LodStep) {
  const startedAt = performance.now();
  const input: ChunkInput = { ...world.prepare(id), ...(planes && { planes }), ...(lod && { lod }) };
  return { input, chunk: id, coordinate: input.origin.map(value => value / input.side),
    epoch: world.epoch, revision: world.versions[id], dependencies: world.meshVersion(id),
    inputBytes: input.halo.byteLength, startedAt, haloMs: performance.now() - startedAt };
}

export type ChunkInput = ReturnType<World['prepare']> & { planes?: MeshPlanes; lod?: LodStep };

export function greedyChunk({ origin, side, halo, lod }: ChunkInput, slab?: { axis: number; low: number; high: number },
  compute = computeGreedyGeometry) {
  const startedAt = performance.now();
  const cells = lod ? coarsenHalo(halo, side, lod) : halo;
  const voxels: Voxel[] = [];
  const low = [-1, -1, -1], high = [side, side, side], stride = side + 2;
  if (slab) {
    low[slab.axis] = slab.low;
    high[slab.axis] = slab.high;
  }
  for (let z = low[2]; z <= high[2]; z++) for (let y = low[1]; y <= high[1]; y++) {
    let offset = (z + 1) * stride ** 2 + (y + 1) * stride + low[0] + 1;
    for (let x = low[0]; x <= high[0]; x++) {
      const material = cells[offset++];
      if (material) voxels.push({ x: origin[0] + x, y: origin[1] + y, z: origin[2] + z, sx: 1, sy: 1, sz: 1, material, color: colors[material] });
    }
  }
  const unpackedAt = performance.now();
  const raw = compute(voxels, false);
  return { raw, inputVoxels: voxels.length, voxelMs: unpackedAt - startedAt, meshMs: performance.now() - unpackedAt };
}

export function meshChunk(input: ChunkInput) {
  if (input.planes) {
    const geometry = emptyGeometry();
    const work = { inputVoxels: 0, voxelMs: 0, meshMs: 0, clipMs: 0 };
    for (const [axis, planes] of input.planes.entries()) {
      if (!planes.length) continue;
      // The selected planes use only the two layers they separate, including tangent AO halo.
      const { raw, inputVoxels, voxelMs, meshMs } = greedyChunk(input, { axis, low: planes[0] - 1, high: planes.at(-1)! });
      work.inputVoxels += inputVoxels;
      work.voxelMs += voxelMs;
      work.meshMs += meshMs;
      const startedAt = performance.now();
      appendClipped(raw, input.origin, input.side, geometry, axis, new Set(planes));
      work.clipMs += performance.now() - startedAt;
    }
    return { geometry, work };
  }
  const { raw, ...work } = greedyChunk(input);
  const startedAt = performance.now();
  const geometry = clipChunk(raw, input.origin, input.side);
  return { geometry, work: { ...work, clipMs: performance.now() - startedAt } };
}
