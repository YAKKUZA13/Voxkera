import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { compileDesign } from '../scripts/ai-native/design/compile.mjs';
import { parseDesign, designJsonSchema } from '../scripts/ai-native/design/schema.mjs';
import { grid, batches } from '../scripts/ai-native/design/grid.mjs';
import { measureForm } from '../scripts/ai-native/check-form.mjs';

const skill = 'skills/voxkera-assets';
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const source = (name) => skill + '/assets/design/' + name + '.json';
assert.deepEqual(read(skill + '/references/character-design.schema.json'), designJsonSchema());
for (const [name, grips] of [
  ['widow', 0],
  ['colossus', 6],
]) {
  const plan = read(source(name + '.plan'));
  const design = read(source(name));
  const before = JSON.stringify(design);
  const { recipe, report } = compileDesign(design);
  assert.equal(JSON.stringify(design), before);
  assert.deepEqual(compileDesign(design).recipe, recipe);
  const compiled = compileCharacterAssetText(JSON.stringify(recipe));
  assert.ok(compiled.ok);
  assert.deepEqual(compiled.asset.metrics, report.metrics);
  const painted = [];
  const inspected = compileDesign(design, {
    decorate({ id, grid, pivot }) {
      painted.push(id);
      const cells = grid.snapshot();
      assert.ok(cells.length > 0);
      const first = cells[0].color;
      cells[0].color = 'not-in-palette';
      pivot[0] += 1;
      assert.equal(grid.snapshot()[0].color, first);
    },
  });
  assert.deepEqual(painted, report.costs.map((p) => p.id));
  assert.deepEqual(inspected.recipe, recipe);
  assert.equal(report.contacts.components, 1);
  assert.equal(report.metrics.voxels, report.metrics.candidateCells);
  assert.ok(recipe.parts.every((p) => p.shapes.length <= CHARACTER_LIMITS.shapesPerPart));
  assert.deepEqual(measureForm(compiled.asset.character, plan).warnings, []);
  const core = recipe.sockets.find((s) => s.id === 'core');
  assert.equal(core.part, 'torso');
  const wrists = recipe.sockets.filter((s) => s.id.endsWith('_grip'));
  assert.equal(wrists.length, grips);
  // The hand and its weapon must share the actual grip cell as well as a transform.
  const contains = (id, p) =>
    recipe.parts
      .filter((part) => part.id === id || part.id.startsWith(id + '_'))
      .some((part) => part.shapes.some((s) => p.every((v, i) => v >= s.min[i] && v <= s.max[i])));
  for (const wrist of wrists) {
    const gear = recipe.parts.find((p) => p.id === wrist.id.replace(/_grip$/, '_gear'));
    assert.equal(gear.parent, wrist.part);
    assert.deepEqual(gear.pivot, wrist.position);
    assert.ok(contains(gear.id, wrist.position) && contains(wrist.part, wrist.position));
    assert.ok(
      recipe.clips.every(
        (c) =>
          c.tracks.some((t) => t.part === wrist.part) && !c.tracks.some((t) => t.part === gear.id),
      ),
    );
  }
  assert.equal(recipe.clips.length, 8);
  for (const clip of recipe.clips) {
    if (clip.id.startsWith('boss-')) {
      assert.equal(clip.duration, 1);
      assert.deepEqual(clip.events, [{ time: 0.5, id: 'impact' }]);
    }
    for (const t of clip.tracks) {
      if (clip.loop) {
        assert.deepEqual(t.keys[0].rotation, t.keys.at(-1).rotation);
        assert.deepEqual(t.keys[0].translation, t.keys.at(-1).translation);
      }
    }
  }
}

const proto = read(source('colossus'));
for (const mutate of [
  (d) => (d.formatVersion = 2),
  (d) => d.torso.reverse(),
  (d) => (d.unexpected = 1),
  (d) => d.limbs.push(d.limbs[0]),
  (d) => (d.limbs[0].kind = 'stilt'),
  (d) => (d.limbs[0].pair = false),
  (d) => (d.limbs[0].path[0][0] = -1),
  (d) => (d.limbs[0].path[1] = d.limbs[0].path[0]),
  (d) => (d.robe.hemY = 125),
  (d) => (d.coreY = 0),
]) {
  const d = structuredClone(proto);
  mutate(d);
  assert.throws(() => parseDesign(d));
}
assert.throws(
  () =>
    compileDesign({
      ...proto,
      torso: [
        [5, 22, 18],
        [145, 22, 18],
      ],
      robe: undefined,
    }),
  /Voxel budget/,
);
const g = grid({ max: 10000, used: 0 });
for (let x = 0; x < 20; x++) for (let z = 0; z < 20; z++) g.dot(x, 2, z, (x + z) % 2 ? 'a' : 'b');
g.dot(1, 2, 2, 'override');
const groups = batches(g.boxes(), 64);
assert.ok(groups.every((group) => group.length <= 64));
assert.equal(groups.flat().length, 400);
assert.deepEqual(groups.flat().find((s) => s.color === 'override').min, [1, 2, 2]);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-design-'));
try {
  const file = path.join(tmp, 'output.json');
  const run = (src) =>
    spawnSync(process.execPath, ['scripts/ai-native/design/cli.mjs', src, file], {
      encoding: 'utf8',
    });
  const invalid = path.join(tmp, 'bad.json');
  fs.writeFileSync(invalid, '{}');
  assert.equal(run(invalid).status, 2);
  assert.ok(!fs.existsSync(file));
  const ok = run(source('widow'));
  assert.equal(ok.status, 0, ok.stderr);
  const saved = fs.readFileSync(file, 'utf8');
  assert.equal(
    JSON.parse(ok.stdout).metrics.voxels,
    compileCharacterAssetText(saved).asset.metrics.voxels,
  );
  assert.equal(run(source('colossus')).status, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
  const plan = path.join(tmp, 'plan.json'),
    out = path.join(tmp, 'proposed');
  const fit = (dest) =>
    spawnSync(
      process.execPath,
      ['scripts/ai-native/design/cli.mjs', '--fit', source('widow'), plan, dest],
      { encoding: 'utf8' },
    );
  const target = { form: { aspect: [0.67, 0.75], rows: [{ y: 0.17, runs: [4, 8] }] } };
  fs.writeFileSync(plan, JSON.stringify(target));
  const proposal = fit(out);
  assert.equal(proposal.status, 0, proposal.stderr);
  const r = read(path.join(out, 'report.json'));
  assert.equal(r.initial.warnings.length, 1);
  assert.equal(r.measured.warnings.length, 0);
  assert.ok(r.adjustment.width > 1);
  assert.deepEqual(
    read(path.join(out, 'recipe.json')),
    compileDesign(read(path.join(out, 'design.json'))).recipe,
  );
  assert.deepEqual(read(plan), target);
  assert.equal(fit(out).status, 2);
  const other = path.join(tmp, 'unreachable');
  fs.writeFileSync(
    plan,
    JSON.stringify({ form: { aspect: [0, 1], rows: [{ y: 0, runs: [100, 200] }] } }),
  );
  assert.equal(fit(other).status, 1);
  assert.equal(read(path.join(other, 'report.json')).ok, false);
  assert.deepEqual(read(path.join(other, 'design.json')), read(source('widow')));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(
  'PASS CharacterDesignV1 schema, deterministic compilation, shape, grip, motion, budgets and CLI',
);
