import { cellSize } from './fixture.mjs';

export const latest = items => [...new Map(items.map(item => [item.id, item])).values()];

function coverage(query) {
  return [Math.floor((query.x - query.radius) / cellSize), Math.floor((query.x + query.radius) / cellSize),
    Math.floor((query.z - query.radius) / cellSize), Math.floor((query.z + query.radius) / cellSize)];
}

export function intersects(item, query) {
  const distanceX = item.x - query.x;
  const distanceZ = item.z - query.z;
  const reach = item.radius + query.radius;
  return distanceX * distanceX + distanceZ * distanceZ <= reach * reach;
}

export function reference(items, queries) {
  const sorted = items.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const boxes = sorted.map(coverage);
  return queries.map(query => {
    const box = coverage(query);
    const candidates = [];
    const exact = [];
    for (let i = 0; i < sorted.length; i++) {
      const other = boxes[i];
      if (box[0] <= other[1] && box[1] >= other[0] && box[2] <= other[3] && box[3] >= other[2]) candidates.push(sorted[i]);
      if (intersects(sorted[i], query)) exact.push(sorted[i].id);
    }
    return { candidates, exact };
  });
}
