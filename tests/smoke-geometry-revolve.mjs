import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { compileEdit, compareEdit } from '../research/geometry/compiler.mjs';

const read = (path) => readFileSync('research/geometry/revolve/' + path + '.json', 'utf8');
const source = read('plinth');
const edit = JSON.parse(read('bowl'));
const base = {
  kind: 'revolve',
  color: 'stone',
  center: [-4, 6, 3],
  offset: [2, 1, -2],
  axis: 'y',
  profile: [
    [0, -3],
    [5, -3],
    [5, 5],
    [0, 5],
  ],
};
const text = (ops) => JSON.stringify({ ...edit, operations: ops });
const bake = (...ops) => compileEdit(source, text(ops));
const estimate = (...ops) => compileEdit(source, text(ops), { estimateOnly: true });

function cells(result) {
  assert(result.ok, JSON.stringify(result.errors));
  assert.deepEqual(result.report.delta, { missing: 0, extra: 0, recolored: 0 });
  const { asset } = compileCharacterAssetText(result.text);
  const part = asset.character.root.children.find((p) => p.name === 'ornament');
  return new Map(
    part.voxels.map((v) => [[v.x, v.y, v.z].join(','), asset.recipe.palette[v.material].id]),
  );
}

// Analytic occupancy in world coordinates, independent of the profile edge algorithm.
for (const axis of ['x', 'y', 'z']) {
  const dim = 'xyz'.indexOf(axis);
  for (const [profile, accept, count] of [
    [base.profile, (rr) => rr <= 25, 729],
    [
      [
        [0, -3],
        [5, -3],
        [0, 5],
      ],
      (rr, h) => 64 * rr <= 25 * (5 - h) ** 2,
      253,
    ],
    [
      [
        [3, -3],
        [5, -3],
        [5, 5],
        [3, 5],
      ],
      (rr) => rr >= 9 && rr <= 25,
      504,
    ],
  ]) {
    const op = { ...base, axis, profile },
      expected = new Map();
    for (let x = -6; x <= 6; x++)
      for (let y = -6; y <= 6; y++)
        for (let z = -6; z <= 6; z++) {
          const p = [x, y, z],
            h = p[dim],
            rr = x * x + y * y + z * z - h * h;
          if (h >= -3 && h <= 5 && accept(rr, h))
            expected.set(p.map((v, i) => v + [-2, 7, 1][i]).join(','), 'stone');
        }
    assert.equal(expected.size, count);
    const result = await bake(op);
    assert.deepEqual(cells(result), expected);
    assert.equal(result.report.replacement.voxels, count);
    assert.equal(result.report.candidates, 11 * 11 * 9);
    assert.equal(result.report.tests, 11 * 11 * 9 * profile.length);
    assert.equal(result.text, (await bake({ ...op, profile: profile.toReversed() })).text);
    assert.equal(
      result.text,
      (await bake({ ...op, profile: [...profile.slice(1), profile[0]] })).text,
    );
  }
}

// The axis is filled up to the floor of the bowl, then open through the lip.
// Check the entire lattice, including the inner boundary and the concave foot.
const bowl = await compileEdit(source, read('bowl'));
const cup = cells(bowl);
const radii = [
  [0, 3],
  [0, 3],
  [0, 2],
  [0, 2],
  [0, 3],
  [3, 4],
  [4, 5],
  [4, 5],
  [4, 5],
];
const expectedCup = new Map();
for (let i = 0; i < radii.length; i++) {
  const [min, max] = radii[i];
  for (let x = -5; x <= 5; x++)
    for (let z = -5; z <= 5; z++) {
      const rr = x * x + z * z;
      if (rr >= min ** 2 && rr <= max ** 2) expectedCup.set([x, i + 2, z].join(','), 'bronze');
    }
}
assert.deepEqual(cup, expectedCup);
const column = cells(await compileEdit(source, read('column')));
for (let y = 2; y <= 24; y++) assert.equal(column.get('0,' + y + ',0'), 'stone');
assert.equal(column.get('3,4,0'), 'bronze');
assert.equal(column.get('3,6,0'), 'stone');
const sword = readFileSync('tests/fixtures/rune-sword.json', 'utf8');
const rune = await compileEdit(sword, read('rune'));
assert(rune.ok);
assert.deepEqual(JSON.parse(rune.text).sockets, JSON.parse(sword).sockets);
assert.equal((await compareEdit(sword, read('rune'), rune.text)).exact, true);

// Mixed operations must still obey last-paint-wins on the rotation axis.
const patch = {
  kind: 'extrude',
  axis: 'z',
  polygon: [
    [-2, 7],
    [-1, 7],
    [-2, 8],
  ],
  interval: [1, 1],
  color: 'bronze',
};
assert.equal(cells(await bake(base, patch)).get('-2,7,1'), 'bronze');
assert.equal(cells(await bake(patch, base)).get('-2,7,1'), 'stone');
function reject(r, code, path) {
  assert(!r.ok && !('text' in r));
  assert.equal(r.errors[0].code, code, JSON.stringify(r.errors));
  if (path) assert.equal(r.errors[0].path, path);
}
for (const [props, code, path] of [
  [
    {
      profile: [
        [0, 0],
        [-1, 2],
        [3, 2],
      ],
    },
    'NegativeRadius',
    '/operations/0/profile/1/0',
  ],
  [
    {
      profile: [
        [0, 0],
        [3, 3],
        [3, 0],
        [0, 2],
      ],
    },
    'SelfIntersection',
  ],
  [
    {
      profile: [
        [0, 0],
        [0, 1],
        [0, 2],
      ],
    },
    'OverlappingEdges',
  ],
  [
    {
      profile: [
        [0, 0],
        [0, 0],
        [3, 2],
      ],
    },
    'ZeroEdge',
  ],
  [
    {
      profile: [
        [0, 0],
        [1.5, 1],
        [0, 2],
      ],
    },
    'InvalidEdit',
  ],
  [{ axis: 'w' }, 'InvalidEdit'],
  [{ center: undefined }, 'InvalidEdit'],
  [{ angle: 180 }, 'InvalidEdit'],
  [{ center: [250, 0, 0] }, 'Bounds'],
  [{ offset: [0, -1, -255] }, 'Bounds'],
]) {
  reject(await estimate({ ...base, ...props }), code, path);
}
const boundary = { ...base, center: [249, 0, -249] };
const step = (await estimate(boundary)).estimate.steps[0];
assert.deepEqual(step.min, [246, -2, -256]);
assert.deepEqual(step.max, [256, 6, -246]);
const edgeCells = cells(await bake(boundary));
assert(edgeCells.has('256,1,-251') && edgeCells.has('251,1,-256'));
const large = {
  ...base,
  profile: [
    [0, 0],
    [50, 0],
    [50, 12],
    [0, 12],
  ],
};
reject(await estimate(large, large), 'CandidateBudget', '/operations/1');
const costly = {
  ...large,
  profile: [
    [0, 0],
    [10, 0],
    [20, 0],
    [30, 0],
    [40, 0],
    [50, 0],
    [50, 12],
    [0, 12],
  ],
};
reject(await estimate(costly, costly), 'CandidateBudget');
const work = {
  ...costly,
  profile: [...costly.profile.slice(0, 6), [50, 4], [50, 8], [50, 12], [0, 12]],
};
const smaller = { ...work, profile: work.profile.map(([r, h]) => [r, Math.min(h, 10)]) };
assert((await estimate(smaller)).ok);
reject(await bake(smaller, smaller), 'WorkBudget', '/operations/1');
reject(await bake(large), 'VoxelBudget');
reject(
  await bake({
    ...base,
    profile: [
      [0, 0],
      [12, 0],
      [0, 10],
    ],
  }),
  'ShapeBudget',
);
console.log(
  'PASS Revolve: 3 axes, exact cylinder/cone/tube, cavity, boundaries, mixed paint and preflight budgets',
);
