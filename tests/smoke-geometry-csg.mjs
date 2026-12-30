import assert from 'node:assert/strict';
import { readFileSync as read, mkdtempSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { compileEdit, compareEdit } from '../research/geometry/compiler.mjs';
import { checkOpening } from '../research/geometry/csg/openings.mjs';

const fixture = (name) => read('research/geometry/csg/' + name + '.json', 'utf8');
const base = 'research/geometry/revolve/plinth.json',
  source = read(base, 'utf8'),
  edit = JSON.parse(fixture('arch'));
const text = (operations) => JSON.stringify({ ...edit, operations });
const run = (ops, estimateOnly = false) => compileEdit(source, text(ops), { estimateOnly });
const csg = (op, left, right) => ({ kind: 'csg', op, left, right });
const union = (a, b) => csg('union', a, b);
const diff = (a, b) => csg('difference', a, b);
const both = (a, b) => csg('intersection', a, b);
const slab = (x, color) => ({
  kind: 'extrude',
  color,
  axis: 'z',
  polygon: [
    [0, 2],
    [2, 2],
    [2, 4],
    [0, 4],
  ],
  interval: [-1, 1],
  offset: [x, 0, 0],
});
const a = slab(-2, 'bronze'),
  b = slab(-1, 'stone'),
  c = slab(2, 'basalt');
const selected = { kind: 'selected', part: 'ornament' };
function map(r) {
  assert(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(r.report.delta, { missing: 0, extra: 0, recolored: 0 });
  return importedMap(r.text);
}
function importedMap(text) {
  const { asset } = compileCharacterAssetText(text);
  return new Map(
    asset.character.root.children[0].voxels.map((v) => [
      [v.x, v.y, v.z].join(','),
      asset.recipe.palette[v.material].id,
    ]),
  );
}
async function reject(ops, code, path) {
  for (const estimateOnly of [true, false]) {
    const r = await run(ops, estimateOnly);
    assert(!r.ok && !('text' in r), code);
    assert.equal(r.errors[0].code, code, JSON.stringify(r.errors));
    if (path) assert.equal(r.errors[0].path, path);
  }
}
const A = await run([a]);
for (const op of [both(a, a), union(a, a), union(a, both(a, c)), diff(a, diff(b, b))]) {
  assert.equal((await run([op])).text, A.text);
}
for (const op of [diff(a, a), both(a, c), diff(selected, selected)]) {
  const empty = await run([op]);
  assert(!empty.ok && !('text' in empty));
  assert.equal(empty.errors[0].code, 'EmptyResult');
  assert.equal(empty.errors[0].csgOccupancy.at(-1).voxels, 0);
}
assert.equal((await run([diff(a, a), b])).text, (await run([b])).text);
for (const [op, left, right] of [
  [union, a, b],
  [union, b, a],
  [both, a, b],
  [both, b, a],
  [diff, a, b],
  [diff, b, a],
]) {
  const r = await run([op(left, right)]),
    expected = new Map();
  const L = map(await run([left])),
    R = map(await run([right]));
  for (let x = -2; x <= 1; x++)
    for (let y = 2; y <= 4; y++)
      for (let z = -1; z <= 1; z++) {
        const key = [x, y, z].join(',');
        const color =
          op === union
            ? (R.get(key) ?? L.get(key))
            : op === both
              ? R.has(key) && L.get(key)
              : !R.has(key) && L.get(key);
        if (color) expected.set(key, color);
      }
  assert.deepEqual(map(r), expected);
  const s = r.report;
  for (const key of ['tests', 'candidates'])
    assert.equal(
      s[key],
      s.csgNodes.reduce((n, node) => n + node[key], 0),
    );
  assert.deepEqual(
    s.csgOccupancy.map((m) => m.voxels),
    [27, 27, expected.size],
  );
}
assert.deepEqual(map(await run([union(a, b)])), map(await run([a, b])));
assert.deepEqual(map(await run([union(a, b), a])), map(await run([union(b, a)])));
assert.notDeepEqual(map(await run([diff(union(a, b), b)])), map(await run([union(a, diff(b, b))])));
assert.deepEqual(map(await run([union(selected, diff(selected, selected))])), importedMap(source));

// Compare both associations of every pair of Boolean operations against
// a scalar truth table at each cell, including cases with empty subtrees.
const truth = {
  union: (l, r) => r ?? l,
  difference: (l, r) => (r === undefined ? l : undefined),
  intersection: (l, r) => (r === undefined ? undefined : l),
};
const operands = [a, b, slab(0, 'basalt')];
const maps = await Promise.all(operands.map(async (leaf) => map(await run([leaf]))));
const keys = new Set(maps.flatMap((m) => [...m.keys()]));
for (const [x, X] of Object.entries(truth))
  for (const [y, Y] of Object.entries(truth)) {
    for (const order of [
      [0, 1, 2],
      [2, 0, 1],
      [1, 2, 0],
    ])
      for (const leftFirst of [false, true]) {
        const [p, q, r] = order.map((i) => operands[i]);
        const op = leftFirst ? csg(y, csg(x, p, q), r) : csg(x, p, csg(y, q, r));
        const expected = new Map();
        for (const key of keys) {
          const [l, m, n] = order.map((i) => maps[i].get(key));
          const color = leftFirst ? Y(X(l, m), n) : X(l, Y(m, n));
          if (color !== undefined) expected.set(key, color);
        }
        const result = await run([op]);
        if (expected.size) assert.deepEqual(map(result), expected);
        else assert.equal(result.errors[0].code, 'EmptyResult');
      }
  }

const shifted = {
  kind: 'loft',
  axis: 'z',
  color: 'stone',
  sections: [
    { at: -1, start: 0, polygon: a.polygon },
    { at: 1, start: 0, polygon: b.polygon.map(([x, y]) => [x - 1, y]) },
  ],
};
const mixed = await run([union(a, shifted)]);
assert.equal(mixed.report.loftConnectivity[0].path, '/operations/0/right');
assert.deepEqual(map(mixed), map(await run([a, shifted])));
await reject(
  [diff(a, { kind: 'selected', part: 'base' })],
  'CrossPart',
  '/operations/0/right/part',
);
await reject([union(a, { ...b, part: 'base' })], 'CrossPart', '/operations/0/right/part');
await reject([selected], 'InvalidOperand', '/operations/0');
await reject([csg('xor', a, b)], 'InvalidEdit', '/operations/0/op');
await reject([union(a, { ...b, color: 'unknown' })], 'UnknownColor', '/operations/0/right/color');
await reject([diff(a, { ...b, offset: [256, 0, 0] })], 'Bounds', '/operations/0/right/offset/0');
let deep = a;
for (let i = 0; i < 7; i++) deep = union(deep, a);
assert((await run([deep], true)).ok);
await reject([union(deep, a)], 'DepthLimit');
let wide = a;
for (let i = 0; i < 4; i++) wide = union(wide, wide);
assert((await run([wide, a], true)).ok);
await reject([wide, a, a], 'NodeLimit');

// This sweep would fail at raster time. All later CSG costs must be
// rejected before it is evaluated, even if the final output is empty.
const probe = {
  kind: 'sweep',
  knots: [
    [0.4, 0.4, 0.4, 0.01],
    [0.5, 0.5, 0.5, 0.01],
  ],
  color: 'stone',
};
assert.equal((await run([probe])).errors[0].code, 'EmptyGeometry');
const far = union({ ...a, offset: [-180, -180, 0] }, { ...a, offset: [180, 180, 0] });
await reject([probe, diff(far, far)], 'CandidateBudget', '/operations/1/left');
const large = {
  ...a,
  interval: [0, 250],
  polygon: [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ],
};
await reject([probe, diff(large, a)], 'IntermediateVoxelBudget', '/operations/1/left');
const expensive = {
  ...a,
  interval: [0, 0],
  polygon: [...Array.from({ length: 61 }, (_, i) => [i, 0]), [60, 60], [0, 60], [0, 30]],
};
let costly = expensive;
for (let i = 0; i < 3; i++) costly = both(costly, costly);
assert((await run([costly], true)).ok);
await reject([probe, diff(costly, expensive)], 'WorkBudget');

for (const [name, file, count] of [
  ['arch', base, 53],
  ['helmet', 'tests/fixtures/warden.json', 6],
]) {
  const input = read(file, 'utf8'),
    ops = fixture(name),
    r = await compileEdit(input, ops);
  assert(r.ok);
  assert.deepEqual(r, await compileEdit(input, ops));
  assert((await compareEdit(input, ops, r.text)).exact);
  assert.equal(checkOpening(name, r.text), count);
}
const dir = mkdtempSync(join(tmpdir(), 'csg-'));
try {
  const file = join(dir, 'empty.json'),
    output = join(dir, 'export.json');
  writeFileSync(file, text([diff(a, a)]));
  const cli = spawnSync(
    process.execPath,
    ['research/geometry/cli.mjs', 'bake', base, file, output],
    { encoding: 'utf8' },
  );
  assert.equal(cli.status, 1);
  assert.equal(JSON.parse(cli.stderr).errors[0].code, 'EmptyResult');
  assert(!existsSync(output));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log('PASS CSG materials, order, empty sets, through openings, bounded trees, exact V1');
