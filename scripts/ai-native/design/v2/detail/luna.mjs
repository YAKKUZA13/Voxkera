// Development evidence only. The archived Luna designs are not test fixtures.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { measureForm } from '../../../check-form.mjs';
import { compileWithDetail } from './index.mjs';

const read = (file) => JSON.parse(readFileSync(file));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const save = (file, data) =>
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
const zero = { profile: 'readable', silhouette: 0, surface: 0, ornament: 0, materials: 0 };
const configs = { base: zero };
for (const profile of ['readable', 'balanced', 'rich']) configs[profile] = { profile };
for (const axis of ['silhouette', 'surface', 'ornament', 'materials'])
  configs[axis] = { ...zero, [axis]: 2 };

function auditAnchors(recipe, original) {
  for (const key of ['clips', 'quality', 'sockets', 'budget'])
    assert.deepEqual(recipe[key], original[key]);
  assert.equal(recipe.clips.length, 8);
  assert.equal(
    recipe.clips.flatMap((c) => c.events ?? []).filter((e) => e.id === 'impact').length,
    4,
  );
  const contains = (id, position) =>
    recipe.parts.some(
      (p) =>
        (p.id === id || p.id.startsWith(id + '_')) &&
        p.shapes.some((s) => position.every((c, i) => c >= s.min[i] && c <= s.max[i])),
    );
  for (const { id, part, position } of recipe.sockets) {
    assert.ok(contains(part, position));
    if (id.endsWith('_grip')) {
      const gear = recipe.parts.find((p) => p.id === id.replace(/_grip$/, '_gear'));
      assert.equal(gear.parent, part);
      assert.deepEqual(gear.pivot, position);
      assert.ok(contains(gear.id, position));
    }
  }
}

const output = resolve(process.argv[2]);
mkdirSync(output);
const manifest = [];
for (const [boss, folder, hash] of [
  [5, 'fit5', '5c064f639c5254a4a43a9bc06ac7a40945881443b0d935739db529e8c7463e0e'],
  [6, 'fitted6', '32f8f67ad335f078b1f7d634873fab2a2c9809e244aaf840f3778e7baaacc5c2'],
]) {
  const source = 'artifacts/design-v1/' + folder;
  const dir = join(output, String(boss));
  mkdirSync(dir);
  assert.equal(sha(readFileSync(source + '/recipe.json')), hash);
  const base = read(source + '/design.json');
  const plan = read('artifacts/design-v1/' + boss + '-plan.json');
  const before = JSON.stringify(base);
  const original = read(source + '/recipe.json');
  save(join(dir, 'design.json'), base);
  save(join(dir, 'plan.json'), plan);
  for (const [name, detail] of Object.entries(configs)) {
    const { recipe, report } = compileWithDetail(base, detail);
    const text = JSON.stringify(recipe) + '\n';
    assert.equal(JSON.stringify(base), before);
    assert.deepEqual(compileWithDetail(base, detail).recipe, recipe);
    assert.equal(report.detail.attempts.length, 1);
    assert.equal(report.contacts.components, 1);
    assert.equal(report.detail.attempts[0].cost.bytes, Buffer.byteLength(text));
    if (name === 'base') assert.equal(sha(text), hash);
    if (name === 'materials') assert.deepEqual(recipe.parts, original.parts);
    auditAnchors(recipe, original);
    assert.deepEqual(report.detail.inactive, []);
    const loaded = compileCharacterAssetText(text);
    assert.ok(loaded.ok);
    assert.deepEqual(loaded.asset.metrics, report.metrics);
    const form = measureForm(loaded.asset.character, plan);
    assert.deepEqual(form.warnings, []);
    const dest = join(dir, name);
    mkdirSync(dest);
    save(join(dest, 'detail.json'), detail);
    save(join(dest, 'report.json'), { ...report, form, sha256: sha(text) });
    writeFileSync(join(dest, 'recipe.json'), text, { flag: 'wx' });
    manifest.push({
      boss,
      name,
      sha256: sha(text),
      cost: report.detail.attempts[0].cost,
      review: manifest.length + 1,
    });
    console.log(join(dest, 'recipe.json'));
  }
  for (const [name, voxels] of [
    ['tight', boss === 5 ? 15050 : 77100],
    ['impossible', boss === 5 ? 14814 : 76676],
  ]) {
    const detail = { profile: 'rich', budget: { voxels } };
    try {
      const { report, recipe } = compileWithDetail(base, detail);
      assert.equal(name, 'tight');
      assert.ok(report.detail.attempts.length > 1);
      assert.equal(report.detail.applied.silhouette, 2);
      assert.equal(report.contacts.components, 1);
      auditAnchors(recipe, original);
      const text = JSON.stringify(recipe) + '\n';
      const loaded = compileCharacterAssetText(text);
      assert.ok(loaded.ok);
      assert.deepEqual(measureForm(loaded.asset.character, plan).warnings, []);
      writeFileSync(join(dir, 'tight-recipe.json'), text, { flag: 'wx' });
      save(join(dir, name + '.json'), {
        ok: true,
        detail,
        report: report.detail,
        sha256: sha(text),
      });
    } catch (error) {
      if (name !== 'impossible' || !error.report) throw error;
      save(join(dir, name + '.json'), {
        ok: false,
        detail,
        report: error.report.detail,
        error: error.message,
      });
    }
  }
}
save(join(output, 'manifest.json'), manifest);
