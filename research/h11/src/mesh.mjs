import { computeGreedyGeometry } from '../engine/voxel-greedy.js';
import { colors } from './world.mjs';

export const quadWords = 47;
export const wallTime = () => performance.timeOrigin + performance.now();

export function voxelsFor(job) {
  const [x0, y0, z0] = job.origin;
  const voxels = [];
  let i = 0;
  for (let z = -1; z <= job.side; z++) {
    for (let y = -1; y <= job.side; y++) {
      for (let x = -1; x <= job.side; x++) {
        const material = job.halo[i++];
        if (material) voxels.push({ x: x + x0, y: y + y0, z: z + z0, sx: 1, sy: 1, sz: 1,
          color: colors[material], material });
      }
    }
  }
  return voxels;
}

// Production quads are axis-aligned. Clip in the tangent plane only if
// their occupied center in the normal direction belongs to this chunk.
export function clipMesh(mesh, origin, side) {
  const { positions, normals, colors, indices, materialIds } = mesh;
  const geometry = [];
  for (let vertex = 0; vertex < positions.length / 3; vertex += 4) {
    const v0 = vertex * 3;
    const axis = normals[v0] !== 0 ? 0 : normals[v0 + 1] !== 0 ? 1 : 2;
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const sign = normals[v0 + axis];
    const plane = positions[v0 + axis];
    const owner = plane - sign * 0.5;
    if (owner < origin[axis] || owner >= origin[axis] + side) continue;

    const minU = Math.max(positions[v0 + u], origin[u] - 0.5);
    const maxU = Math.min(positions[v0 + 6 + u], origin[u] + side - 0.5);
    const minV = Math.max(positions[v0 + v], origin[v] - 0.5);
    const maxV = Math.min(positions[v0 + 6 + v], origin[v] + side - 0.5);
    if (minU >= maxU || minV >= maxV) continue;
    const clipped = minU !== positions[v0 + u] || maxU !== positions[v0 + 6 + u] ||
      minV !== positions[v0 + v] || maxV !== positions[v0 + 6 + v];
    const c0 = vertex * 4;
    if (clipped) {
      // Only a merged (constant corner color/AO) rectangle can cross the clip boundary.
      for (let offset = 4; offset < 16; offset++) {
        if (colors[c0 + offset] !== colors[c0 + offset % 4]) throw new Error('Varying corner color on clipped quad');
      }
    }
    for (let corner = 0; corner < 4; corner++) {
      const p = [0, 0, 0];
      p[axis] = plane;
      p[u] = corner === 1 || corner === 2 ? maxU : minU;
      p[v] = corner >= 2 ? maxV : minV;
      geometry.push(...p);
    }
    for (let i = 0; i < 12; i++) geometry.push(normals[v0 + i]);
    for (let i = 0; i < 16; i++) geometry.push(colors[c0 + i]);
    const q = vertex / 4;
    for (let i = 0; i < 6; i++) geometry.push(indices[q * 6 + i] - vertex);
    geometry.push(materialIds[q]);
  }
  return geometry;
}

export function meshJob(job) {
  const started = wallTime();
  const voxels = voxelsFor(job);
  const unpacked = wallTime();
  const mesh = computeGreedyGeometry(voxels, false);
  const meshed = wallTime();
  const geometry = clipMesh(mesh, job.origin, job.side);
  return { id: job.id, stamps: job.stamps, geometry, started,
    unpackMs: unpacked - started, meshMs: meshed - unpacked, clipMs: wallTime() - meshed };
}
