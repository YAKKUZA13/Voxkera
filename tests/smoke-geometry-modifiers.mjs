import assert from 'node:assert/strict';
import { readFileSync as read } from 'node:fs';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { compileEdit, compareEdit } from '../research/geometry/compiler.mjs';
import { experiment } from '../research/geometry/modifiers/deform-probe.mjs';

const example = (name) => read('research/geometry/modifiers/' + name + '.json', 'utf8');
const source = read('research/geometry/revolve/plinth.json', 'utf8');
const template = JSON.parse(example('arcade'));
const run = (operations, parameters = [], estimateOnly = false) =>
  compileEdit(source, JSON.stringify({ ...template, operations, parameters }), { estimateOnly });
function cells(r) {
  assert(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(r.report.delta, { missing: 0, extra: 0, recolored: 0 });
  const { asset } = compileCharacterAssetText(r.text);
  return new Map(
    asset.character.root.children[0].voxels.map((v) => [
      [v.x, v.y, v.z].join(','),
      asset.recipe.palette[v.material].id,
    ]),
  );
}
async function reject(ops, params, code, path) {
  for (const estimateOnly of [true, false]) {
    const r = await run(ops, params, estimateOnly);
    assert(!r.ok && !('text' in r), code);
    assert.equal(r.errors[0].code, code, JSON.stringify(r.errors));
    if (path) assert.equal(r.errors[0].path, path);
  }
}
const mirror = (input, axis = 'x', at = 1) => ({ kind: 'mirror', axis, at, input });
const linear = (input, count = 3, step = [2, 0, 0]) => ({
  kind: 'linearArray',
  input,
  count,
  step,
});
const circle = (input, count = 4, axis = 'y', center = [1, 2, 1]) => ({
  kind: 'circularArray',
  input,
  count,
  axis,
  center,
});
const block = {
  kind: 'extrude',
  axis: 'z',
  interval: [0, 1],
  polygon: [
    [2, 3],
    [4, 3],
    [4, 4],
    [2, 4],
  ],
  color: 'stone',
};
const color = { ...block, color: 'bronze', offset: [1, 0, 0] };
const painted = { kind: 'csg', op: 'union', left: block, right: color };
const original = await run([painted]);
for (const axis of ['x', 'y', 'z']) {
  const reflected = await run([mirror(painted, axis)]);
  const expected = new Map();
  for (const [key, value] of cells(original)) {
    const p = key.split(',').map(Number),
      k = 'xyz'.indexOf(axis);
    p[k] = 2 - p[k];
    expected.set(p.join(','), value);
  }
  assert.deepEqual(cells(reflected), expected);
  assert.equal((await run([mirror(mirror(painted, axis), axis)])).text, original.text);
  const circular = await run([circle(painted, 4, axis)]);
  const rotated = new Map();
  for (let copy = 0; copy < 4; copy++)
    for (const [key, value] of cells(original)) {
      const k = 'xyz'.indexOf(axis),
        u = (k + 1) % 3,
        v = (k + 2) % 3;
      const center = [1, 2, 1],
        p = key
          .split(',')
          .map(Number)
          .map((x, i) => x - center[i]);
      for (let j = 0; j < copy; j++) [p[u], p[v]] = [-p[v], p[u]];
      rotated.set(p.map((x, i) => x + center[i]).join(','), value);
    }
  assert.deepEqual(cells(circular), rotated);
}
// Independent inverse sampling on a larger window, including 45° diagonals.
const samples = new Map(),
  paintedCells = cells(original);
for (let i = 0; i < 8; i++) {
  const c = Math.cos((i * Math.PI) / 4),
    s = Math.sin((i * Math.PI) / 4);
  for (let x = -8; x <= 8; x++)
    for (let y = 3; y <= 4; y++)
      for (let z = -8; z <= 8; z++) {
        const u = Math.round(1 + c * (x - 1) - s * (z - 1)),
          v = Math.round(1 + s * (x - 1) + c * (z - 1));
        const paint = paintedCells.get([u, y, v].join(','));
        if (paint) samples.set([x, y, z].join(','), paint);
      }
}
assert.deepEqual(cells(await run([circle(painted, 8)])), samples);
const repeats = await run([linear(painted, 3, [0, 0, 0])]);
assert.equal(repeats.text, original.text);
assert.equal(repeats.report.modifiers[0].overlaps, 2 * cells(original).size);
const stripe = await run([linear(painted)]);
assert.equal(cells(stripe).get('4,3,0'), 'stone');
assert.equal(cells(stripe).get('5,3,0'), 'bronze');
assert.equal(cells(await run([linear(painted), color])).get('4,3,0'), 'bronze');
assert.equal((await run([circle(painted, 1)])).text, original.text);
const id = { param: 'n' },
  n = { id: 'n', type: 'integer', value: 3, min: 1, max: 4 };
for (const value of [1, 3, 4]) {
  const r = await run([linear(block, id)], [{ ...n, value }]);
  assert.equal(r.text, (await run([linear(block, value)])).text);
  assert.equal(r.report.expandedNodes, 1 + value);
}
await reject([linear(block, id)], [], 'UnknownParameter', '/operations/0/count');
await reject([linear(block, id)], [n, n], 'DuplicateParameter');
await reject([linear(block, id)], [{ ...n, value: 0 }], 'ParameterRange');
await reject([linear(block, id)], [{ ...n, min: 7 }], 'ParameterRange');
await reject([linear(block, id)], [{ ...n, value: 2.5 }], 'InvalidParameter');
await reject([linear(block, id)], [{ ...n, type: 'number' }], 'ParameterType');
await reject([linear(block, { ...id, add: 2 })], [n], 'InvalidReference');
await reject(
  [linear(block, id)],
  [{ ...n, value: 'globalThis.untrusted = true' }],
  'InvalidParameter',
);
await reject([linear(block, id)], [{ ...n, formula: '1+1' }], 'InvalidParameter');
await reject([linear(block, 0)], [], 'InvalidEdit');
await reject([circle(block, 3, 'y', [255, 0, 255])], [], 'Bounds');
await reject([linear(block, 3, [126, 0, 0]), mirror(block, 'x', -200)], [], 'Bounds');
await reject([mirror({ kind: 'selected', part: 'base' })], [], 'CrossPart');
assert.equal((await run([linear(block, 31, [0, 0, 0])], [], true)).estimate.expandedNodes, 32);
await reject([linear(block, 32)], [], 'ExpansionLimit');
await reject([linear(linear(block, 6), 5)], [], 'ExpansionLimit');
let deep = block;
for (let i = 0; i < 8; i++) deep = mirror(deep);
await reject([deep], [], 'DepthLimit');
// An oversized subtree must win over a raster failure in an earlier root.
const needle = {
  kind: 'sweep',
  knots: [
    [0.4, 0.4, 0.4, 0.01],
    [0.5, 0.5, 0.5, 0.01],
  ],
  color: 'stone',
};
await reject([needle, linear(linear(block, 6), 6)], [], 'ExpansionLimit');
await reject(
  [needle, linear({ ...block, interval: [0, 210] }, 5, [4, 0, 0])],
  [],
  'IntermediateVoxelBudget',
);
const dot = {
  kind: 'sweep',
  knots: [
    [2, 3, 0, 0.1],
    [2, 3.1, 0, 0.1],
  ],
  color: 'stone',
};
const lost = await run([circle(dot, 8, 'y', [0, 0, 0])]);
assert.equal(lost.errors?.[0].code, 'EmptyCopy', JSON.stringify(lost.errors));
assert.equal(lost.errors[0].copy, 1);
const far = {
  kind: 'csg',
  op: 'union',
  left: { ...block, offset: [-65, -65, 0] },
  right: { ...block, offset: [65, 65, 0] },
};
await reject([linear(far, 9, [0, 0, 0])], [], 'CandidateBudget');
const gap = {
  kind: 'csg',
  op: 'intersection',
  left: block,
  right: { ...block, offset: [10, 0, 0] },
};
assert.equal((await run([mirror(gap), block])).text, (await run([block])).text);
for (const name of ['arcade', 'ribs', 'spikes']) {
  const base = name === 'spikes' ? read('tests/fixtures/warden.json', 'utf8') : source;
  const edit = example(name);
  const r = await compileEdit(base, edit);
  assert(r.ok, JSON.stringify(r.errors));
  assert.deepEqual(await compileEdit(base, edit), r);
  assert((await compareEdit(base, edit, r.text)).exact);
  const report = r.report.modifiers[0];
  assert.equal(report.counts.reduce((a, b) => a + b) - report.overlaps, report.voxels);
  if (name === 'ribs') {
    assert.deepEqual(report.counts, [135, 168, 135, 168, 135, 168, 135, 168]);
    const voxels = cells(r);
    for (let i = 0; i < 8; i++) {
      const a = (Math.PI * i) / 4;
      assert.equal(
        voxels.get([Math.round(6 * Math.cos(a)), 12, Math.round(6 * Math.sin(a))].join(',')),
        'bronze',
      );
    }
    const queue = [[0, 2, 0]];
    voxels.delete(queue[0].join(','));
    for (const point of queue)
      for (let j = 0; j < 3; j++)
        for (const sign of [-1, 1]) {
          const q = point.slice();
          q[j] += sign;
          if (voxels.delete(q.join(','))) queue.push(q);
        }
    assert.equal(voxels.size, 0);
  }
  if (name === 'arcade')
    for (const x of [-8, 0, 8])
      for (let z = -1; z <= 1; z++) {
        assert(!cells(r).has([x, 6, z].join(',')));
        assert(cells(r).has([x, 11, z].join(',')));
      }
}
const probes = experiment();
assert.deepEqual(probes, JSON.parse(example('deformation')));
const probe = (kind, n) => probes.find((p) => p.kind === kind && p.segments === n);
assert.equal(probe('bend', 8).boxes, 11);
assert.equal(probe('twist', 12).boxes, 17);
assert.equal(probe('twist', 16).missing, 8);
assert.equal(probe('thin', 12).components, 7);
assert.equal(probe('thin', 12).error, 'Disconnected');
console.log(
  'PASS parameters, expansion, symmetry, material order, repeated copies, angular sampling, V1 and deformation probes',
);
