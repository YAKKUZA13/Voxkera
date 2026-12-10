import { parentPort } from 'node:worker_threads';
import { compileCharacterAsset, computeGreedyGeometry } from '@voxkera/voxel-core';
import { SpatialHashXZ } from '@voxkera/engine-terrain';

const spatial = new SpatialHashXZ(8);
for (let i = 0; i < 2048; i++) {
  spatial.insert({ id: String(i), x: (i * 19) % 161, z: (i * 61) % 149, radius: 1 });
}

export function execute({ kind, size, seed, recipe }) {
  if (kind === 'query') {
    return Array.from({ length: size }, (_, i) =>
      spatial.query((seed + 17 * i) % 150, (seed * 3 + 23 * i) % 140, 4)
        .map(item => item.id));
  }
  if (kind === 'model') {
    return Array.from({ length: size }, () => {
      const result = compileCharacterAsset(JSON.parse(recipe));
      if (!result.ok) throw new Error(JSON.stringify(result.errors));
      return result.asset;
    });
  }
  const voxels = [];
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      const height = 1 + ((x * 37 + z * 41 + seed) % 7);
      for (let y = 0; y < height; y++) {
        voxels.push({ x, y, z, sx: 1, sy: 1, sz: 1, color: [.5, .7, .3], material: y % 2 });
      }
    }
  }
  return computeGreedyGeometry(voxels, false);
}

parentPort?.on('message', job => {
  const since = performance.now();
  const result = execute(job);
  parentPort.postMessage({ result, compute: performance.now() - since });
});
