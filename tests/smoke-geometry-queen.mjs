import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { audit, read, source, hash } from '../research/geometry/queen/audit.mjs';
import { compareEdit } from '../research/geometry/compiler.mjs';

const { results } = await audit();
const dir = mkdtempSync(join(tmpdir(), 'queen-'));
function run(cmd, edit, name, ok = true) {
  const r = spawnSync(
    process.execPath,
    [
      'research/geometry/cli.mjs',
      cmd,
      'research/ai-native/boss-lab/5-astra/first.json',
      'research/geometry/queen/' + edit + '.json',
      ...(name ? [join(dir, name)] : []),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, ok ? 0 : 1, r.stderr);
  return JSON.parse(ok ? r.stdout : r.stderr);
}
try {
  for (const [name, count] of [
    ['crescent', 64],
    ['hook', 63],
  ]) {
    const r = results[name];
    assert.equal(r.bladeShapes, count);
    const { estimate } = run('estimate', name);
    assert.equal(estimate.available, 28);
    assert.equal(
      estimate.steps.reduce((n, s) => n + s.candidates, 0),
      estimate.candidates,
    );
    assert.equal(
      estimate.steps.reduce((n, s) => n + s.tests, 0),
      estimate.tests,
    );
    assert(estimate.steps.find((s) => s.kind === 'sweep').min[1] > 128);
    const { report } = run('bake', name, name);
    assert.deepEqual(report, r.export);
    assert.equal(run('compare', name, name).exact, true);
    assert.equal(run('bake', name, name, false).errors[0].code, 'EEXIST');
    assert.equal(hash(readFileSync(join(dir, name))), r.sha256);
    assert.deepEqual(report.delta, { missing: 0, extra: 0, recolored: 0 });
    assert.equal(
      report.sourceDelta.extra - report.sourceDelta.missing,
      r.metrics.voxels - results.original.metrics.voxels,
    );
  }
  const mismatch = run('compare', 'hook', 'crescent', false).errors[0];
  assert.equal(mismatch.code, 'CandidateMismatch');
  assert(mismatch.delta.missing > 0 && mismatch.delta.extra > 0);
  const recipe = JSON.parse(readFileSync(join(dir, 'hook'), 'utf8'));
  recipe.sockets[0].position[1]++;
  const changed = await compareEdit(source, read('hook.json'), JSON.stringify(recipe));
  assert.equal(changed.errors[0].code, 'CandidateMismatch');
  assert.deepEqual(changed.errors[0].delta, { missing: 0, extra: 0, recolored: 0 });
  assert.equal(run('bake', 'rejected/over-budget', 'failed', false).errors[0].code, 'ShapeBudget');
  assert(!existsSync(join(dir, 'failed')));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log('PASS Queen blade geometry, contacts, rig, export, estimate, compare and rejection');
