export const seed = 417;
export const threshold = 0.35;
export const viewport = { width: 1280, height: 800 };
export const variants = ['chunk', 'full', 'brick', 'mask', 'hybrid'];

const mix = { fixture: 'mixed', side: 32, count: 8, aim: [31.5, 15] };
export const scenarios = [
  { ...mix, id: 'W2', kind: 'w2' },
  { ...mix, id: 'local-1', kind: 'local' },
  { ...mix, id: 'seam-8', kind: 'seam' },
  { ...mix, id: 'coalesced-4', kind: 'burst' },
  ...[1, 10, 25, 50].flatMap(percent => ['clustered', 'random'].map(kind =>
    ({ ...mix, id: `mixed-${percent}-${kind}`, kind, percent }))),
  { fixture: 'solid', side: 16, count: 4, aim: [7.5, 7.5], id: 'solid-remerge-16', kind: 'top' },
  { fixture: 'checkerboard', side: 16, count: 4, aim: [7.5, 7.5], id: 'checker-seam-16', kind: 'seam' },
  { fixture: 'sparse', side: 64, count: 4, aim: [31.5, 31.5], id: 'sparse-local-64', kind: 'local' },
  { fixture: 'sparse', side: 64, count: 4, aim: [31.5, 31.5], id: 'sparse-1-random-64', kind: 'random', percent: 1 },
  { fixture: 'sparse', side: 64, count: 4, aim: [31.5, 31.5], id: 'sparse-1-clustered-64', kind: 'clustered', percent: 1 },
];

function cluster(side, count) {
  const edge = Math.ceil(Math.cbrt(count));
  const min = Math.max(0, Math.floor((side - edge) / 2));
  const result = [];
  for (let z = min; z < min + edge && result.length < count; z++) {
    for (let y = min; y < min + edge && result.length < count; y++) {
      for (let x = min; x < min + edge && result.length < count; x++) result.push([x, y, z]);
    }
  }
  return result;
}

function random(side, count) {
  const result = new Set();
  let state = seed;
  while (result.size < count) {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    result.add((state >>> 0) % side ** 3);
  }
  return Array.from(result, value => [value % side, Math.floor(value / side) % side, Math.floor(value / side ** 2)]);
}

export function workload(scenario) {
  const { side, kind, percent } = scenario;
  const mid = Math.floor(side / 2);
  if (kind === 'w2') return { commands: [{ points: [[31, 31, 8]], material: 2 }],
    ray: { origin: [31, 33, 8], direction: [0, -1, 0] } };
  if (kind === 'local') return { commands: [{ points: [[mid, mid, mid]] }],
    ray: { origin: [mid, side + 1, mid], direction: [0, -1, 0] } };
  if (kind === 'top') return { commands: [{ points: [[mid, side - 1, mid]] }],
    ray: { origin: [mid, side + 1, mid], direction: [0, -1, 0] } };
  if (kind === 'seam' || kind === 'burst') {
    const points = [side - 1, side].flatMap(x => [mid - 1, mid].flatMap(y => [mid - 1, mid].map(z => [x, y, z])));
    return { commands: kind === 'burst' ? Array.from({ length: 4 }, (_, i) => ({ points: points.slice(i * 2, i * 2 + 2) }))
      : [{ points }], ray: { origin: [side - 1, side + 1, mid], direction: [0, -1, 0] } };
  }
  const count = Math.round(side ** 3 * percent / 100);
  const points = kind === 'clustered' ? cluster(side, count) : random(side, count);
  const [x, , z] = points[0];
  return { commands: [{ points }], ray: { origin: [x, side + 1, z], direction: [0, -1, 0] } };
}
