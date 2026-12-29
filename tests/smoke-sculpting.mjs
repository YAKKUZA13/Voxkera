import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fitBudget } from '../skills/voxkera-assets/scripts/fit-budget.mjs';
import { inspectContacts } from '../skills/voxkera-assets/scripts/contacts.mjs';
import * as engineRecipe from '@voxkera/engine-recipe';
import { geometryCost } from '../skills/voxkera-assets/scripts/geometry-cost.mjs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import {
  loft,
  spine,
  mirrorX,
  inspectForm,
} from '../skills/voxkera-assets/scripts/form.mjs';

const starter = JSON.parse(
  fs.readFileSync('skills/voxkera-assets/assets/starter.json', 'utf8'),
);
function compile(shapes, child = []) {
  const recipe = structuredClone(starter);
  recipe.parts[0].shapes = shapes;
  recipe.parts[1].shapes = child;
  recipe.budget = {
    maxCandidateCells: 250000,
    maxMeshingCells: 250000,
    maxVoxels: 100000,
  };
  const result = compileCharacterAssetText(JSON.stringify(recipe));
  assert.ok(result.ok, JSON.stringify(result.errors));
  return result.asset.character;
}

// Cross-sections stay in absolute coordinates and retain front color after merging.
const profile = [
  [8, 4, 0, 3, 3],
  [14, 5, 1, 7, 5],
  [19, 4, 1, 5, 4],
];
const plate = loft(profile, 'body', { ridge: 'eyes' });
const solids = compile(plate).root.voxels;
const cell = (x, y, z) =>
  solids.find((v) => v.x === x && v.y === y && v.z === z);
assert.deepEqual(cell(5, 14, 3).color, starter.palette[1].color);
assert.deepEqual(cell(5, 14, 2).color, starter.palette[0].color);
assert.equal(cell(2, 14, 3), undefined);
assert.ok(cell(2, 14, 1));
assert.deepEqual(
  loft(
    [
      [4, 0, 0, 2, 1],
      [-7, 0, 0, 2, 1],
    ],
    'body',
    { axis: 'x' },
  ),
  [{ kind: 'box', min: [-7, -1, 0], max: [4, 0, 0], color: 'body' }],
);
assert.deepEqual(mirrorX(mirrorX([...plate, ...starter.parts[0].shapes])), [
  ...plate,
  ...starter.parts[0].shapes,
]);
assert.throws(
  () =>
    loft(
      [
        [0, 0, 0, 2, 1],
        [2, 0, 0, 2, 1],
        [0, 0, 0, 2, 1],
      ],
      'body',
    ),
  /strictly/,
);
assert.throws(
  () =>
    spine(
      [
        [256, 0, 0, 3],
        [0, 0, 0, 1],
      ],
      'body',
    ),
  /outside/,
);
assert.throws(
  () =>
    spine(
      [
        [2, 3, 4, 0],
        [0, 0, 0, 1],
      ],
      'body',
    ),
  /positive/,
);

// A needle with one-cell diagonal tips stays face-connected through direction changes.
const tip = spine(
  [
    [0, 3, 2, 3],
    [3, 6, -1, 1],
    [-2, 11, 4, 1],
  ],
  'body',
);
assert.equal(inspectContacts(compile(tip)).components, 1);
const detached = inspectContacts(
  compile(
    [
      { kind: 'box', min: [-1, 0, 0], max: [1, 0, 0], color: 'body' },
      { kind: 'box', min: [2, 1, 0], max: [2, 1, 0], color: 'body' },
    ],
    [{ kind: 'box', min: [-1, 0, 0], max: [0, 0, 0], color: 'body' }],
  ),
);
assert.equal(detached.components, 2);
assert.equal(detached.largestFraction, 0.75);
assert.deepEqual(detached.largestDetached, [
  { cells: 1, min: [2, 1, 0], max: [2, 1, 0], parts: ['body'] },
]);

// Filling a window behind two prongs keeps the outer dimensions identical.
// The projected run and fill checks must still detect the lost negative space.
const right = loft(
  [
    [0, 2, 0, 1, 1],
    [4, 2, 0, 1, 1],
  ],
  'body',
);
const arch = [
  ...right,
  ...mirrorX(right),
  { kind: 'box', min: [-2, 0, 0], max: [2, 0, 0], color: 'body' },
];
const target = {
  aspect: [1, 1],
  rows: [
    { y: 0, span: [1, 1], runs: [1, 1] },
    { y: 0.75, runs: [2, 2], fill: [0.4, 0.4] },
  ],
};
assert.deepEqual(inspectForm(compile(arch), target).warnings, []);
const closed = compile(arch, [
  { kind: 'box', min: [-2, 3, -1], max: [2, 3, -1], color: 'body' },
]);
const result = inspectForm(closed, target);
assert.deepEqual(
  result.warnings.map((w) => w.path),
  ['rows[1].runs', 'rows[1].fill'],
);
assert.equal(result.rows[1].fill, 1);
assert.equal(result.depth, 2);
assert.throws(
  () => inspectForm(closed, { ...target, rows: [{ y: 1.1, runs: [1, 1] }] }),
  /Expected y/,
);
assert.throws(
  () => inspectForm(closed, { ...target, aspect: [2, 1] }),
  /Invalid range/,
);
// Keep animation and anchors in the same grid as the geometry. The host
// still checks each proposal, and schema errors cannot trigger rescaling.
const sample = structuredClone(starter);
sample.parts.push({
  id: 'joint',
  parent: 'body',
  pivot: [0, 0, 0],
  shapes: [],
});
sample.parts[1].shapes.push({
  kind: 'ellipsoid',
  center: [0.5, 4.7, 0],
  radii: [2, 1.5, 0.8],
  color: 'body',
});
const costs = geometryCost(sample.parts, engineRecipe);
const loaded = engineRecipe.loadCharacterRecipe(JSON.stringify(sample));
assert.equal(loaded.ok, true);
assert.equal(costs.candidateCells, loaded.candidateCells);
assert.equal(costs.meshingCells, loaded.meshingCells);
assert.equal(costs.largestBounds.at(-1).meshingCells, 0);
assert.deepEqual(costs.oversized, []);
sample.parts[0].shapes = Array.from(
  { length: 65 },
  () => sample.parts[0].shapes[0],
);
assert.equal(geometryCost(sample.parts, engineRecipe).oversized[0].id, 'body');

const large = structuredClone(starter);
large.parts[0].shapes = [
  { kind: 'box', min: [-4, 0, -4], max: [4, 5, 4], color: 'body' },
];
large.budget.maxVoxels = 370;
large.clips[0].tracks[0].keys[1].translation = [1, 2, -3];
const snapshot = JSON.stringify(large);
const recovered = fitBudget(large, compileCharacterAssetText);
assert.equal(recovered.ok, true);
assert.ok(recovered.percent < 100);
assert.equal(recovered.attempts[0].errors[0].code, 'VoxelBudget');
assert.equal(JSON.stringify(large), snapshot);
assert.deepEqual(recovered.recipe.budget, large.budget);
assert.equal(recovered.recipe.parts[1].pivot[1], (4 * recovered.percent) / 100);
assert.equal(
  recovered.recipe.sockets[0].position[1],
  (6 * recovered.percent) / 100,
);
const key = recovered.recipe.clips[0].tracks[0].keys[1];
assert.equal(key.translation[2], (-3 * recovered.percent) / 100);
assert.deepEqual(key.rotation, large.clips[0].tracks[0].keys[1].rotation);
assert.equal(fitBudget(starter, compileCharacterAssetText).percent, 100);
const bad = fitBudget({ ...large, kind: 'unknown' }, compileCharacterAssetText);
assert.equal(bad.ok, false);
assert.equal(bad.attempts.length, 1);
const tiny = fitBudget(
  { ...large, budget: { ...large.budget, maxVoxels: 1 } },
  compileCharacterAssetText,
);
assert.equal(tiny.ok, false);
assert.ok(!tiny.recipe);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxkera-form-'));
try {
  const plan = path.join(tmp, 'intake.json');
  const source = path.join(tmp, 'candidate.json');
  fs.writeFileSync(source, JSON.stringify(starter));
  function cli(intake, status) {
    fs.writeFileSync(plan, JSON.stringify(intake));
    const res = spawnSync(
      process.execPath,
      ['scripts/ai-native/check-form.mjs', source, plan],
      { encoding: 'utf8' },
    );
    assert.equal(res.status, status, res.stderr + res.stdout);
    return JSON.parse(res.stdout);
  }
  assert.equal(cli({}, 2).stage, 'intake');
  const form = { aspect: [0.6, 0.8], rows: [{ y: 0.33, runs: [1, 1] }] };
  const pass = cli({ form }, 0);
  assert.equal(pass.visualReview, 'notEvaluated');
  assert.equal(pass.contacts.components, 1);
  assert.equal(pass.height, 7);
  const miss = cli({ form, gridHeight: [8, 12], depthRatio: [0.1, 0.2] }, 1);
  assert.equal(miss.compiled, true);
  assert.deepEqual(
    miss.warnings.map((w) => w.path),
    ['gridHeight', 'depthRatio'],
  );
  assert.equal(pass.recipeSha256, miss.recipeSha256);
  assert.notEqual(pass.intakeSha256, miss.intakeSha256);
  fs.writeFileSync(source, '{"formatVersion":2}');
  assert.equal(cli({ form }, 2).compiled, false);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(
  'PASS sculpting helpers, public v1 compile, connected tips, projected gaps and CLI diagnostics',
);
