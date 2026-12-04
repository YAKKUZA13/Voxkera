import { createHash } from 'node:crypto';
import { createMasonryVoxels } from '@voxkera/voxel-core';
import { colors, makeWorld } from '../examples/terrain/src/world.ts';

export const seed = 417;
export const voxel = (x, y, z, color, material) => ({ x, y, z, sx: 1, sy: 1, sz: 1, color, material });
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const geometryDigest = ({ positions, normals, colors, indices, materialIds }) =>
  digest([positions, normals, colors, indices, materialIds]);
export const masonryOptions = { width: 48, height: 24, depth: 4, seed };

function terrain(side, name) {
  const { read } = makeWorld(side, name, seed, 1);
  const result = [];
  for (let z = 0; z < side; z++) for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const material = read(x, y, z);
    if (material) result.push(voxel(x - side, y, z - side, colors[material], material));
  }
  return result;
}

export function fixtures() {
  return {
    'mixed-16': terrain(16, 'mixed'),
    'mixed-32': terrain(32, 'mixed'),
    'solid-32': terrain(32, 'solid'),
    'checker-16': terrain(16, 'checkerboard'),
    'sparse-32': terrain(32, 'sparse'),
    masonry: createMasonryVoxels(masonryOptions),
  };
}

export function newProfile() {
  return { now: () => performance.now(), lookupMs: 0, maskMs: 0, mergeMs: 0, emissionMs: 0,
    scratchAllocations: 0, scratchBytes: 0, sweep: 'dense' };
}

export function percentiles(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = p => sorted[Math.ceil(p * sorted.length) - 1];
  return { p50: at(.5), p95: at(.95) };
}
