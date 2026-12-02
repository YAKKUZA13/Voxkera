export const cellSize = 4;
export const modes = ['sequential', 'worker-shards', 'arv-shared'];
export const layouts = ['uniform', 'clusters', 'hotspot'];
export const schema = 1;

export function random(seed) {
  let state = seed | 0;
  return limit => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

export function shuffle(list, seed) {
  const copy = list.slice();
  const next = random(seed);
  for (let i = copy.length - 1; i > 0; i--) {
    const j = next(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function owner(id, lanes) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % lanes;
}

export function splitItems(items, lanes) {
  const groups = Array.from({ length: lanes }, () => []);
  for (const item of items) groups[owner(item.id, lanes)].push(item);
  return groups;
}

export function fixture(layout, size, seed, queryCount) {
  const next = random(seed);
  const centers = [[-80, -48], [-36, 64], [44, -80], [64, 56]];
  const area = 256;
  const items = Array.from({ length: size }, (_, i) => {
    let x = next(area * 4) / 4 - area / 2;
    let z = next(area * 4) / 4 - area / 2;
    if (layout === 'clusters') {
      const [cx, cz] = centers[next(centers.length)];
      x = cx + next(121) / 4 - 15;
      z = cz + next(121) / 4 - 15;
    } else if (layout === 'hotspot' && i % 10 !== 0) {
      x = next(49) / 4 - 6;
      z = next(49) / 4 - 6;
    }
    return { id: 'm' + i.toString(36), x, z, radius: next(9) / 4 };
  });
  const changed = shuffle(items, seed ^ 993).slice(0, Math.max(1, Math.floor(size / 8)));
  const updates = changed.map((item, i) => ({
    ...item, x: item.x + (i % 2 ? -1 : 1) * (4 + next(45) / 4),
    z: item.z + (i % 3 ? 1 : -1) * (4 + next(35) / 4),
    radius: next(9) / 4,
  }));
  function makeQueries() {
    return Array.from({ length: queryCount }, (_, i) => {
      const near = i % 4 !== 0;
      const item = items[next(items.length)];
      return { x: near ? item.x + (next(25) - 12) / 4 : (next(area * 4) - area * 2) / 4,
        z: near ? item.z + (next(25) - 12) / 4 : (next(area * 4) - area * 2) / 4, radius: next(17) / 4 };
    });
  }
  return { items, updates, before: makeQueries(), after: makeQueries() };
}

export const gate = {
  items: [
    { id: 'k9', x: -4, z: 0, radius: 0 },
    { id: 'k10', x: -0.5, z: -4, radius: 1.5 },
    { id: 'k0', x: 4, z: 4, radius: 4 },
    { id: 'K', x: -8, z: 0, radius: 0 },
    { id: 'k9', x: -3.75, z: 0, radius: 0.25 },
    { id: 'k2', x: 3.75, z: 3.75, radius: 0 },
    { id: 'touch', x: 5, z: 0, radius: 1 },
  ],
  updates: [
    { id: 'k0', x: -12, z: -8, radius: 1 },
    { id: 'k9', x: 4, z: 0, radius: 0 },
    { id: 'k0', x: 0, z: 0, radius: 2 },
    { id: 'new', x: -3.75, z: -3.75, radius: 0.25 },
    { id: 'k9', x: -4, z: -4, radius: 0 },
  ],
  before: [
    { x: -4, z: 0, radius: 0 }, { x: 0, z: 0, radius: 4 }, { x: 4, z: 4, radius: 0 },
    { x: -4, z: -4, radius: 1 }, { x: -8, z: 0, radius: 0 }, { x: 0, z: 0, radius: 0 },
  ],
  after: [
    { x: -12, z: -8, radius: 0 }, { x: 8, z: 8, radius: 0 }, { x: 0, z: 0, radius: 4 },
    { x: -4, z: -4, radius: 0 }, { x: 5, z: 0, radius: 0 }, { x: 12, z: 12, radius: 0 },
  ],
};
