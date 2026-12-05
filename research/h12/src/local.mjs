import { SpatialHashXZ } from '../production/spatial-hash.js';
import { cellSize } from './fixture.mjs';

export const createIndex = () => new SpatialHashXZ(cellSize);

export function writeItems(index, items) {
  const start = performance.now();
  for (const item of items) index.insert(item);
  return { kernelMs: performance.now() - start, count: items.length };
}

export function readItems(index, queries) {
  const start = performance.now();
  const rows = queries.map(q => index.query(q.x, q.z, q.radius));
  return { rows, kernelMs: performance.now() - start };
}

export function makeSequential() {
  const index = createIndex();
  return {
    change: async items => ({ laneMs: [writeItems(index, items).kernelMs], mergeMs: 0 }),
    query: async queries => {
      const result = readItems(index, queries);
      return { rows: result.rows, laneMs: [result.kernelMs], mergeMs: 0 };
    },
    close() {},
  };
}
