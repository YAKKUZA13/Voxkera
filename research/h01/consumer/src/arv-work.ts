import type { Sending } from '@arv/threads';
import type { Voxel } from '@voxkera/voxel-core';
import { meshPart, stamp, type Geometry, type MeshResult, type Part } from './mesh-work';

export function meshWork(parts: Sending<Part[]>, probe?: string): Sending<MeshResult> {
  const meshes: Geometry[] = [];
  for (const part of parts) meshes.push(meshPart(part));
  return { parts: meshes, finished: stamp(), probe };
}

export function copyParts(parts: Part[]): Sending<Part[]> {
  const owned: Part[] = [];
  for (const part of parts) {
    const voxels: Voxel[] = [];
    for (const { x, y, z, sx, sy, sz, color, material } of part.voxels) {
      voxels.push({ x, y, z, sx, sy, sz, color: [color[0], color[1], color[2]], material });
    }
    owned.push({ name: part.name, voxels });
  }
  return owned;
}
