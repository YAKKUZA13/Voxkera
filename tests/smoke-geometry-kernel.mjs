import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { baselineRecipe } from '../research/e5/compare.mjs';
import { voxelizeSweep } from '../research/e5/tapered-sweep.mjs';
import { geometryProbes } from '../scripts/ai-native/geometry-probes.mjs';
import { bindEdit, compileEdit } from '../research/geometry/compiler.mjs';

const probes = geometryProbes.probes;
const source = JSON.stringify(baselineRecipe(probes[0], 64), null, 2) + '\n';
const { edit } = await bindEdit(source, { part: 'root', start: 0, count: 64 });
const run = (operations, options) =>
  compileEdit(source, JSON.stringify({ ...edit, operations }), options);
const square = [
  [0, 0],
  [2, 0],
  [2, 2],
  [0, 2],
];
const extrusion = { kind: 'extrude', color: 'gold', axis: 'z', polygon: square, interval: [0, 1] };
function reject(result, code) {
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, code, JSON.stringify(result.errors));
  assert(!('text' in result));
}
function cells(result) {
  assert(result.ok, JSON.stringify(result.errors));
  const compiled = compileCharacterAssetText(result.text);
  assert(compiled.ok);
  return new Set(compiled.asset.character.root.voxels.map((v) => [v.x, v.y, v.z].join(',')));
}

// Independent winding number and an explicit integer edge test.
function oracle(p) {
  const expected = new Set();
  for (let x = -16; x <= 16; x++)
    for (let y = -16; y <= 16; y++) {
      let winding = 0,
        edge = false;
      for (let i = 0; i < p.polygon.length; i++) {
        const [a, b] = p.polygon[i],
          [c, d] = p.polygon[(i + 1) % p.polygon.length];
        const area = (c - a) * (y - b) - (d - b) * (x - a);
        if (area === 0 && (x - a) * (x - c) + (y - b) * (y - d) <= 0) edge = true;
        if (b <= y && d > y && area > 0) winding++;
        if (b > y && d <= y && area < 0) winding--;
      }
      if (edge || winding) for (let z = 0; z < p.depth; z++) expected.add([x, y, z].join(','));
    }
  return expected;
}
for (const p of probes) {
  const op = p.knots
    ? { kind: 'sweep', color: 'gold', knots: p.knots }
    : { ...extrusion, polygon: p.polygon, interval: [0, p.depth - 1] };
  const expected = p.knots
    ? new Set(
        voxelizeSweep({ prototypeVersion: 1, kind: 'tapered-sweep', knots: p.knots }).cells.map(
          (v) => v.join(','),
        ),
      )
    : oracle(p);
  const result = await run([op]);
  assert.deepEqual(cells(result), expected, p.id);
  assert.deepEqual(result, await run([op]));
  assert.deepEqual(result.report.delta, { missing: 0, extra: 0, recolored: 0 });
  console.log(p.id, expected.size, result.report.replacement.boxes);
}
assert.equal((await run([])).text, source);
reject(await compileEdit(source + ' ', JSON.stringify(edit)), 'StaleSource');
reject(
  await compileEdit(
    source,
    JSON.stringify({ ...edit, range: { ...edit.range, start: 1, count: 63 } }),
  ),
  'StaleRange',
);
reject(
  await run([
    {
      ...extrusion,
      polygon: [
        [0, 0],
        [3, 3],
        [3, 0],
        [0, 2],
      ],
    },
  ]),
  'SelfIntersection',
);
reject(await run([{ ...extrusion, interval: [2, 1] }]), 'ReverseInterval');
reject(await run([{ ...extrusion, offset: [255, 0, 0] }]), 'Bounds');
reject(await run([{ ...extrusion, color: 'bad' }]), 'UnknownColor');
reject(await run([{ ...extrusion, ignored: true }]), 'InvalidEdit');
reject(
  await run([
    {
      kind: 'sweep',
      color: 'gold',
      knots: [
        [1, 2, 3, 1],
        [1, 2, 3, 2],
      ],
    },
  ]),
  'DegenerateSegment',
);
reject(await run(Array(33).fill(extrusion)), 'OperationLimit');
const large = {
  ...extrusion,
  polygon: [
    [0, 0],
    [120, 0],
    [120, 120],
    [0, 120],
  ],
  interval: [0, 9],
};
reject(await run([large, large], { estimateOnly: true }), 'CandidateBudget');
reject(await run([large]), 'VoxelBudget');
const costly = {
  kind: 'sweep',
  color: 'gold',
  knots: Array.from({ length: 32 }, (_, i) => [i, i, i, 6]),
};
reject(await run([costly], { estimateOnly: true }), 'DistanceBudget');
const moderate = { ...costly, knots: costly.knots.map(([x, y, z]) => [x, y, z, 2]) };
reject(await run([moderate, moderate], { estimateOnly: true }), 'WorkBudget');
assert.deepEqual(
  cells(await run([extrusion])),
  cells(await run([{ ...extrusion, polygon: [...square].reverse() }])),
);
for (const [axis, point] of [
  ['x', '1,2,2'],
  ['y', '2,1,2'],
  ['z', '2,2,1'],
])
  assert(cells(await run([{ ...extrusion, axis }])).has(point));

const queen = readFileSync('research/ai-native/boss-lab/5-astra/first.json', 'utf8');
const original = JSON.parse(queen);
const { edit: patch } = await bindEdit(queen, { part: 'blade-dawn', start: 0, count: 1 });
const operations = [
  { ...extrusion, color: 'ink', offset: [18, 153, 0] },
  {
    kind: 'sweep',
    color: 'void',
    knots: [
      [0, 0, 0, 0.6],
      [0, 2, 0, 0.6],
    ],
    offset: [18, 153, 0],
  },
];
const test = async (ops) => compileEdit(queen, JSON.stringify({ ...patch, operations: ops }));
const over = await test([{ ...operations[1], knots: probes[0].knots }]);
reject(over, 'ShapeBudget');
const baked = await test(operations);
assert(baked.ok, JSON.stringify(baked.errors));
const changed = JSON.parse(baked.text);
const target = changed.parts.find((p) => p.id === 'blade-dawn');
const previous = original.parts.find((p) => p.id === 'blade-dawn');
target.shapes.splice(0, baked.report.replacement.boxes, previous.shapes[0]);
assert.deepEqual(changed, original);
console.log(
  'PASS exact Sweep and Extrude, stale edits, budgets, ordered materials and local V1 replacement',
);
