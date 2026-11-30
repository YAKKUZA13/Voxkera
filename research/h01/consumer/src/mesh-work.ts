import { computeGreedyGeometry, type GreedyGeometry, type Voxel } from '@voxkera/voxel-core';

export type Mode = 'A' | 'C' | 'D' | 'F';
export type Part = { name: string; voxels: Voxel[] };
export type Geometry = { name: string; mesh: GreedyGeometry };
export type MeshResult = { parts: Geometry[]; finished: number; probe?: string };
export const fields = ['positions', 'indices', 'colors', 'normals', 'materialIds'] as const;

export function stamp() {
  return performance.timeOrigin + performance.now();
}

export function meshPart(part: Part): Geometry {
  return { name: part.name, mesh: computeGreedyGeometry(part.voxels, false) };
}

export function computeMeshes(parts: Part[], probe?: string): MeshResult {
  return { parts: parts.map(meshPart), finished: stamp(), probe };
}

export function pack(parts: Geometry[]) {
  return parts.map(({ name, mesh }) => {
    const lengths = fields.map(field => mesh[field]?.length ?? -1);
    const values = new Float64Array(lengths.reduce((sum, length) => sum + Math.max(0, length), 0));
    let offset = 0;
    for (const field of fields) {
      const list = mesh[field];
      if (!list) continue;
      values.set(list, offset);
      offset += list.length;
    }
    return { name, lengths, values };
  });
}

export function unpack(parts: ReturnType<typeof pack>): Geometry[] {
  return parts.map(({ name, lengths, values }) => {
    const mesh: GreedyGeometry = { positions: [], indices: [], colors: [], normals: [] };
    let offset = 0;
    for (const [index, field] of fields.entries()) {
      const length = lengths[index]!;
      if (length < 0) continue;
      mesh[field] = Array.from(values.subarray(offset, offset + length));
      offset += length;
    }
    return { name, mesh };
  });
}

export function assertGeometry(expected: Geometry[], actual: Geometry[]) {
  if (expected.length !== actual.length) throw new Error('Missing mesh parts');
  for (let index = 0; index < expected.length; index++) {
    const source = expected[index]!;
    const output = actual[index]!;
    if (source.name !== output.name) throw new Error('Mesh order changed');
    for (const field of fields) {
      const from = source.mesh[field];
      const to = output.mesh[field];
      if (from?.length !== to?.length) throw new Error(`${source.name} ${field} length changed`);
      if (!from || !to) continue;
      for (let i = 0; i < from.length; i++) {
        if (!Number.isFinite(to[i]) || from[i] !== to[i]) throw new Error(`${source.name} ${field}[${i}] changed`);
      }
    }
  }
}
