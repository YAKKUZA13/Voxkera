import { type Sending } from '@arv/threads';
import { computeGreedyGeometry, createMasonryVoxels, type GreedyGeometry, type Voxel } from '@voxkera/voxel-core';

export type Fixture = 'wall' | 'mixed' | 'solid' | 'empty';

export interface Sample {
  fixture: Fixture;
  side: number;
  count: number;
  seed: number;
}

export interface Batch {
  offset: number;
  started: number;
  generatedMs: number;
  ended: number;
  results: GreedyGeometry[];
}

function voxelsFor(fixture: Fixture, side: number, seed: number): Voxel[] {
  if (fixture === 'wall') return createMasonryVoxels({ width: side, height: side, depth: 4, seed });
  const voxels: Voxel[] = [];
  if (fixture === 'empty') return voxels;
  let state = seed;
  for (let z = 0; z < side; z++) {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        if (fixture === 'mixed') {
          if ((state >>> 30) >= 2) continue;
          const material = 1 + ((state >>> 27) & 1);
          const color: Voxel['color'] = material === 1 ? [0.18, 0.48, 0.7] : [0.55, 0.36, 0.2];
          voxels.push({ x, y, z, sx: 1, sy: 1, sz: 1, color, material });
        } else {
          voxels.push({ x, y, z, sx: 1, sy: 1, sz: 1, color: [0.4, 0.4, 0.4] });
        }
      }
    }
  }
  return voxels;
}

export function meshBatch(fixture: Fixture, side: number, seed: number, offset: number, end: number): Sending<Batch> {
  const started = performance.timeOrigin + performance.now();
  let generatedMs = 0;
  const results: GreedyGeometry[] = [];
  for (let i = offset; i < end; i++) {
    const start = performance.now();
    const voxels = voxelsFor(fixture, side, seed + i);
    generatedMs += performance.now() - start;
    results.push(computeGreedyGeometry(voxels, false));
  }
  return { offset, started, generatedMs, ended: performance.timeOrigin + performance.now(), results };
}
