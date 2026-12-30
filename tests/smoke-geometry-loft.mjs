import assert from 'node:assert/strict';
import { readFileSync as read } from 'node:fs';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { checkPolygon } from '../research/geometry/primitives.mjs';
import { transitionIssue } from '../research/geometry/loft/transition.mjs';
import { compileEdit, compareEdit } from '../research/geometry/compiler.mjs';

const fixture = (name) => read('research/geometry/loft/' + name + '.json', 'utf8');
const base = read('research/geometry/revolve/plinth.json', 'utf8');
const edit = JSON.parse(read('research/geometry/revolve/bowl.json', 'utf8'));
const run = (operations, estimateOnly = false) =>
  compileEdit(base, JSON.stringify({ ...edit, operations }), { estimateOnly });
const section = (at, polygon, start = 0) => ({ at, polygon, start });
const loft = (...sections) => ({ kind: 'loft', axis: 'z', color: 'bronze', sections });
const rect = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];
function cells(r) {
  assert(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(r.report.delta, { missing: 0, extra: 0, recolored: 0 });
  const { asset } = compileCharacterAssetText(r.text);
  return new Set(asset.character.root.children[0].voxels.map((v) => [v.x, v.y, v.z].join(',')));
}
const square = rect(0, 0, 2, 2);
for (const axis of ['x', 'y', 'z']) {
  const p = [
    [0, 0],
    [3, 0],
    [3, 1],
    [1, 1],
    [1, 4],
    [0, 4],
  ];
  const extrude = { kind: 'extrude', axis, polygon: p, interval: [-3, 3], color: 'bronze' };
  const same = {
    ...loft(section(-3, p), section(0, [...p.slice(1), p[0]], 5), section(3, p)),
    axis,
  };
  const a = await run([same]),
    b = await run([extrude]);
  assert(a.ok && b.ok);
  assert.equal(a.text, b.text);
  assert.equal(a.report.candidates, b.report.candidates);
  assert.equal(a.report.tests, b.report.tests);

  // At local layer t the lower corner translates by (2t/3, -t/3)
  // while the width and height grow from 2 to 6 and 4.
  const op = {
    ...loft(section(-1, square), section(2, rect(2, -1, 6, 4))),
    axis,
    offset: [-1, 1, 2],
  };
  const result = await run([op]),
    expected = new Set();
  for (let t = 0; t <= 3; t++)
    for (let u = -1; u <= 9; u++)
      for (let v = -2; v <= 4; v++) {
        if (3 * u < 2 * t || 3 * u > 6 + 6 * t || 3 * v < -t || 3 * v > 6 + t) continue;
        const point = [u, v];
        point.splice('xyz'.indexOf(axis), 0, t - 1);
        expected.add(point.map((x, i) => x + op.offset[i]).join(','));
      }
  assert.deepEqual(cells(result), expected);
  assert.deepEqual(result, await run([op]));
  const flipped = op.sections.map((s) => section(s.at, s.polygon.toReversed()));
  assert.equal((await run([{ ...op, sections: flipped }])).text, result.text);
  assert.equal(result.report.loftConnectivity[0].components, 1);
}
const edge = loft(section(-256, square), section(-254, rect(1, 0, 2, 2)));
edge.offset = [253, -256, 0];
assert(cells(await run([edge])).has('256,-254,-254'));
const gap = loft(section(0, square), section(1, rect(3, 0, 2, 2)));
assert.deepEqual((await run([gap])).report.loftConnectivity, [
  { index: 0, voxels: 18, components: 2 },
]);

async function reject(op, code, path) {
  for (const estimate of [true, false]) {
    const r = await run([op], estimate);
    assert.equal(r.ok, false, code);
    assert.equal(r.errors[0].code, code, JSON.stringify(r.errors));
    assert.equal(r.errors[0].path, '/operations/0/' + path);
    assert(!('text' in r));
  }
}
const begin = section(0, square);
await reject({ ...edge, offset: [254, 0, 0] }, 'Bounds', 'offset/0');
for (const [end, code, path] of [
  [section(0, square), 'SectionOrder', 'at'],
  [section(-2, square), 'SectionOrder', 'at'],
  [section(1, square, 4), 'StartIndex', 'start'],
  [section(1, square.slice(0, 3)), 'VertexCount', 'polygon'],
  [section(1, square.toReversed()), 'ReversedSection', 'polygon'],
  [
    section(1, [
      [0, 0],
      [0, 0],
      [3, 2],
      [0, 2],
    ]),
    'ZeroEdge',
    'polygon/0',
  ],
  [
    section(1, [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
    ]),
    'SelfIntersection',
    'polygon/3',
  ],
  [
    section(1, [
      [0, 0],
      [3, 3],
      [3, 0],
      [0, 3],
    ]),
    'SelfIntersection',
    'polygon/2',
  ],
  [section(1, square, 2), 'CollapsedEdge', 'polygon/2'],
  [{ at: 1, polygon: square }, 'InvalidEdit', 'start'],
]) {
  await reject(loft(begin, end), code, 'sections/1/' + path);
}

// Both endpoint triangles have the same winding. No integer slice exists
// strictly between them. The first tangency has a double root and the
// second case inverts and recovers through two irrational roots.
await reject(
  loft(
    section(0, [
      [0, 0],
      [1, 1],
      [3, 2],
    ]),
    section(1, [
      [0, 0],
      [1, -1],
      [1, -2],
    ]),
  ),
  'LoftIntersection',
  'sections/1/polygon/2',
);
await reject(
  loft(
    section(0, [
      [0, 0],
      [1, 2],
      [0, 1],
    ]),
    section(1, [
      [0, 0],
      [-2, 0],
      [1, -2],
    ]),
  ),
  'LoftIntersection',
  'sections/1/polygon/0',
);
// Edge 2 goes from (-2,-4) to (3,6) and vanishes only at t=2/5.
const from = [
    [-6, -5],
    [-1, -2],
    [0, 8],
    [-2, 4],
  ],
  to = [
    [1, 1],
    [4, -6],
    [5, -2],
    [8, 4],
  ];
for (let k = 1; k <= 100; k++) {
  const sample = from.map((p, j) => p.map((x, d) => x * (101 - k) + to[j][d] * k));
  assert.equal(checkPolygon(sample, '/sample'), 1);
}
await reject(loft(section(0, from), section(1, to)), 'CollapsedEdge', 'sections/1/polygon/2');

// Independent oracle for triangles: interpolate twice the signed area from
// t = 0, 1/2 and 1, and test its minimum on the whole interval.
let state = 42;
function coord() {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return (state % 513) - 256;
}
function area([[x, y], [u, v], [a, b]]) {
  return (u - x) * (b - y) - (v - y) * (a - x);
}
function triangle() {
  const p = Array.from({ length: 3 }, () => [coord(), coord()]);
  return area(p) === 0 ? triangle() : area(p) > 0 ? p : p.reverse();
}
for (let i = 0; i < 1000; i++) {
  const p = triangle(),
    q = triangle();
  const c = area(p),
    end = area(q);
  const middle4 = area(p.map(([x, y], j) => [x + q[j][0], y + q[j][1]]));
  const a = 2 * (c + end) - middle4,
    b = end - c - a;
  const invalid = a > 0 && b < 0 && -b < 2 * a && b * b >= 4 * a * c;
  assert.equal(Boolean(transitionIssue(p, q)), invalid, JSON.stringify({ p, q }));
}

const big = loft(section(0, rect(0, 0, 100, 100)), section(12, rect(1, 0, 100, 100)));
assert.equal((await run([big, big], true)).errors[0].code, 'CandidateBudget');
const many = [
  [0, 0],
  [20, 0],
  [40, 0],
  [60, 0],
  [80, 0],
  [100, 0],
  [100, 50],
  [100, 100],
  [50, 100],
  [0, 100],
];
const costly = loft(
  section(0, many),
  section(
    10,
    many.map(([x, y]) => [x + 1, y]),
  ),
);
assert((await run([costly], true)).ok);
assert.equal((await run([costly, costly])).errors[0].code, 'WorkBudget');
assert.equal((await run([big])).errors[0].code, 'VoxelBudget');

for (const [example, name] of [
  ['bracer', 'warden'],
  ['blade', 'rune-sword'],
  ['shell', 'lantern-beetle'],
]) {
  const source = read('tests/fixtures/' + name + '.json', 'utf8'),
    ops = fixture(example);
  const r = await compileEdit(source, ops);
  assert(r.ok, JSON.stringify(r.errors));
  assert.equal(r.report.loftConnectivity[0].components, 1);
  assert((await compareEdit(source, ops, r.text)).exact);
  // Independently flood the complete painted part after the V1 round trip.
  const { asset } = compileCharacterAssetText(r.text);
  const find = (p) => (p.name === r.report.part ? p : p.children?.map(find).find(Boolean));
  const part = find(asset.character.root);
  const points = part.voxels.map((v) => [v.x, v.y, v.z]),
    pending = new Set(points.map(String));
  const queue = [points[0]];
  pending.delete(String(queue[0]));
  for (const p of queue)
    for (let i = 0; i < 3; i++)
      for (const step of [-1, 1]) {
        const q = p.slice();
        q[i] += step;
        if (pending.delete(String(q))) queue.push(q);
      }
  assert.equal(pending.size, 0, example + ' disconnected');
}
console.log(
  'PASS Loft equivalence, rational boundaries, continuous topology, budgets, connectivity and V1',
);
