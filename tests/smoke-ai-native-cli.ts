import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { removeOwned } from '../scripts/lib.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = path.join(root, 'scripts/ai-native/cli.mjs');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'voxkera-cli-test-'));
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/warden.json'), 'utf8'));
function invoke(args: string[]) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: temp, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(result.error, undefined, String(result.error));
  const report = JSON.parse(result.stdout);
  return { result, report };
}
function vector(name: string, input: unknown, expectedCode: string, expectedExit = 2) {
  const file = path.join(temp, `${name}.json`);
  fs.writeFileSync(file, typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input));
  const { result, report } = invoke(['validate', file, '--type', 'character-v1', '--json']);
  assert.equal(result.status, expectedExit, `${name}: ${result.stderr}`);
  assert.equal(report.ok, false, name);
  assert.ok(report.errors.some((issue: { code: string }) => issue.code === expectedCode), JSON.stringify(report));
  assert.ok(report.errors.every((issue: { path: string; severity: string }) => typeof issue.path === 'string' && issue.severity === 'error'));
  return report;
}
const change = (edit: (recipe: typeof fixture) => void) => { const r = structuredClone(fixture); edit(r); return r; };
try {
  const valid = invoke(['validate', path.join(root, 'tests/fixtures/warden.json'), '--type', 'character-v1', '--json']);
  assert.equal(valid.result.status, 0, valid.result.stderr);
  assert.equal(valid.result.stderr, '');
  assert.equal(valid.report.validated, true); assert.equal(valid.report.compiled, true);
  assert.deepEqual(valid.report.stats, { parts: 11, voxels: 353, candidateCells: 620, meshingCells: 646 });
  assert.deepEqual(invoke(['validate', path.join(root, 'tests/fixtures/warden.json'), '--json']).report, valid.report, 'Output is deterministic');
  vector('syntax', '{', 'InvalidJson');
  vector('wrong-kind', { ...fixture, kind: 'prop' }, 'InvalidStructure');
  vector('unknown-field', { ...fixture, script: 'process.exit(99)' }, 'InvalidStructure');
  vector('unknown-shape', change(r => { r.parts[0].shapes[0].kind = 'capsule'; }), 'InvalidStructure');
  vector('duplicate-part', change(r => { r.parts[1].id = r.parts[0].id; }), 'DuplicateId');
  vector('unknown-parent', change(r => { r.parts[1].parent = 'missing'; }), 'UnknownPart');
  vector('cycle', change(r => { r.parts[0].parent = r.parts[1].id; }), 'HierarchyCycle');
  vector('unknown-color', change(r => { r.parts[0].shapes[0].color = 'missing'; }), 'UnknownColor');
  vector('unknown-socket', change(r => { r.sockets[0].part = 'missing'; }), 'UnknownPart');
  vector('negative-budget', change(r => { r.budget.maxVoxels = -1; }), 'InvalidStructure');
  const compileFailure = vector('generated-budget', change(r => { r.budget.maxVoxels = 1; }), 'VoxelBudget', 3);
  assert.equal(compileFailure.validated, true); assert.equal(compileFailure.compiled, false);
  vector('oversized', Buffer.alloc(1000001, 32), 'InputLimit');
  vector('invalid-utf8', Buffer.from([0xff, 0xfe, 0x41]), 'InvalidEncoding');
  const missing = invoke(['validate', path.join(temp, 'missing.json'), '--json']);
  assert.equal(missing.result.status, 2); assert.equal(missing.report.errors[0].code, 'FileReadError');
  const directory = invoke(['validate', temp, '--json']);
  assert.equal(directory.result.status, 2); assert.equal(directory.report.errors[0].code, 'NotAFile');
  assert.equal(invoke(['validate', 'https://example.invalid/a.json', '--json']).result.status, 5);
  assert.equal(invoke(['validate', 'missing.json', '--type', 'building-v3', '--json']).result.status, 5);
  assert.equal(invoke(['validate', '--unexpected', '--json']).result.status, 2);
  assert.equal(invoke(['--help', '--json']).report.ok, true);
  assert.equal(invoke(['--version', '--json']).report.ok, true);
  console.log('PASS asset CLI: deterministic public validation, bounded input/UTF-8/IO, 13 invalid vectors, usage/dialect exits and compile-stage distinction');
} finally { removeOwned(temp, os.tmpdir()); }
