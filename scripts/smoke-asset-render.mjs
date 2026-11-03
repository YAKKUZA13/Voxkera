import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { root } from './lib.mjs';
import { createHash } from 'node:crypto';
const output = path.join(root, 'artifacts/ai-native'); fs.mkdirSync(output, { recursive: true });
const dir = fs.mkdtempSync(path.join(output, 'render-test-'));
const cli = path.join(root, 'scripts/ai-native/cli.mjs');
const run = (args, env = process.env) => {
  const r = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 90000, env });
  assert.equal(r.error, undefined, String(r.error)); return { code: r.status, report: JSON.parse(r.stdout), stderr: r.stderr };
};
// Same id as the viewer's initial warden, different actual geometry: tests import readiness.
const r = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/warden.json'), 'utf8'));
r.parts = [{ id: 'only', pivot: [0, 0, 0], shapes: [{ kind: 'box', min: [0, 0, 0], max: [0, 0, 0], color: r.palette[0].id }] }];
r.clips = []; r.sockets = [];
const input = path.join(dir, 'one-cell.json'); fs.writeFileSync(input, JSON.stringify(r));
const first = run(['render', input, '--out', path.join(dir, 'first')]);
assert.equal(first.code, 0, JSON.stringify(first));
assert.equal(first.report.stats.voxels, 1); assert.equal(first.report.rendered, true);
assert.equal(first.report.visualStatus, 'notEvaluated');
assert.equal(first.report.captures.length, 4);
for (const capture of first.report.captures) {
  const bytes = fs.readFileSync(capture.path); assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), capture.sha256);
}
const duplicate = run(['render', input, '--out', path.join(dir, 'first')]);
assert.equal(duplicate.code, 2); assert.equal(duplicate.report.errors[0].code, 'OutputExists');
const forced = run(['render', input, '--out', path.join(dir, 'first'), '--force']);
assert.equal(forced.code, 0, JSON.stringify(forced));
assert.deepEqual(forced.report.captures.map(c => c.sha256), first.report.captures.map(c => c.sha256));
const second = run(['render', input, '--out', path.join(dir, 'second')]);
assert.equal(second.code, 0, JSON.stringify(second));
assert.deepEqual(second.report.captures.map(c => c.sha256), first.report.captures.map(c => c.sha256), 'Frozen renders must be reproducible in one pinned environment');
fs.writeFileSync(path.join(dir, 'invalid.json'), '{}');
assert.equal(run(['render', path.join(dir, 'invalid.json'), '--out', path.join(dir, 'bad')]).code, 2);
assert.equal(fs.existsSync(path.join(dir, 'bad')), false, 'Invalid data never starts an output job');
const missing = run(['render', input, '--out', path.join(dir, 'missing-browser')], { ...process.env, TOWER_CHROME: path.join(dir, 'absent-browser.exe') });
assert.equal(missing.code, 5); assert.equal(missing.report.rendered, false);
assert.equal(fs.existsSync(path.join(dir, 'missing-browser')), false);
assert.equal(run(['render', input, '--out', path.join(dir, 'bad-views'), '--views', '../escape']).code, 2);
assert.equal(run(['render', input, '--out', path.join(dir, 'bad-clip'), '--clip', 'missing']).code, 2);
r.clips = [{ id: 'offset', duration: 1, loop: false, tracks: [{ part: 'only', interpolation: 'linear', keys: [
  { time: 0, rotation: [0, 0, 0], translation: [0, 0, 0] }, { time: 1, rotation: [0, 0, 0], translation: [100, 0, 0] },
] }] }];
const posedInput = path.join(dir, 'posed.json'); fs.writeFileSync(posedInput, JSON.stringify(r));
const posed = run(['render', posedInput, '--out', path.join(dir, 'posed'), '--clip', 'offset', '--time', '1']);
assert.equal(posed.code, 0, JSON.stringify(posed));
assert.equal(posed.report.captures.length, 4, 'Camera fits the requested pose, not only rest bounds');
console.log(`PASS asset render: real four-view PNG, same-ID import, one-color geometry, deterministic repeat, no-overwrite and missing-browser statuses; ${dir}`);
