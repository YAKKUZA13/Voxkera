import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { auditGeometry } from '../scripts/ai-native/geometry-audit.mjs';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voxkera-geometry-'));
const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/ai-native/geometry-audit.mjs', directory, ...args], { encoding: 'utf8' });
try {
  assert.equal(run().status, 2);
  assert.equal(run('--unknown').status, 2);
  const recipe = JSON.parse(fs.readFileSync('tests/fixtures/rune-sword.json', 'utf8'));
  const box = { kind: 'box', min: [0, 0, 0], max: [0, 0, 0], color: 'steel' };
  const ball = { kind: 'ellipsoid', center: [0, 0, 0], radii: [1, 1, 1], color: 'rune' };
  const empty = { ...ball, center: [30.5, 0, 0], radii: [.1, .1, .1] };
  recipe.parts = [
    { id: 'blade', pivot: [0, 0, 0], shapes: [box, box, ball, empty] },
    { id: 'edge', parent: 'blade', pivot: [0, 0, 0], shapes: [box, { ...box, min: [9, 0, 0], max: [9, 0, 0] }] },
    { id: 'joint', parent: 'edge', pivot: [0, 0, 0], shapes: [] },
  ];
  const source = JSON.stringify(recipe, null, 2);
  fs.mkdirSync(path.join(directory, 'sub'));
  fs.writeFileSync(path.join(directory, 'sub/mixed.JSON'), source);
  fs.writeFileSync(path.join(directory, 'ignore.txt'), 'ignored');
  fs.copyFileSync('tests/fixtures/rune-sword.json', path.join(directory, 'a.json'));
  if (process.platform !== 'win32') fs.symlinkSync(directory, path.join(directory, 'loop'));
  const report = auditGeometry(directory);
  assert.deepEqual(report, auditGeometry(directory));
  if (process.platform !== 'win32') assert.deepEqual(report.skippedLinks, ['loop']);
  assert.deepEqual(report.assets.map(row => row.file), ['a.json', 'sub/mixed.JSON']);
  assert.equal(report.ok, true);
  assert.equal(report.compiledTotals.shapes, 11);
  assert.equal(report.visualQuality, 'not-evaluated');
  assert.equal(report.syntheticControls.length, 10);
  assert.equal(report.syntheticControls.filter(row => row.v1Baseline?.ellipsoids === 64).length, 5);
  assert.equal(report.syntheticControls.filter(row => row.v1Baseline === null).length, 5);
  const mixed = report.assets[1];
  assert.deepEqual(mixed.totals, { parts: 3, shapes: 6, boxes: 4, ellipsoids: 2,
    shapeBytes: recipe.parts.reduce((n, part) => n + Buffer.byteLength(JSON.stringify(part.shapes)), 0),
    candidateCells: 31, meshingCells: 37, voxels: 9 });
  assert.equal(mixed.parts[2].meshingCells, 0);
  assert.equal(mixed.sourceBytes, Buffer.byteLength(source));
  assert.equal(mixed.recipeBytes, Buffer.byteLength(JSON.stringify(recipe)));
  assert.ok(!JSON.stringify(report).includes('criticalFeatures'));
  const timed = run('--timings');
  assert.equal(timed.status, 0, timed.stderr);
  const measured = JSON.parse(timed.stdout);
  assert.equal(measured.corpusSha256, report.corpusSha256);
  assert.ok(measured.assets.every(row => row.medianMs.loadAndValidate >= 0 && row.medianMs.validateAndVoxelize >= 0));

  fs.writeFileSync(path.join(directory, 'b.json'), '{');
  fs.writeFileSync(path.join(directory, 'c.json'), JSON.stringify({ ...recipe, sweep: [] }));
  fs.writeFileSync(path.join(directory, 'd.json'), JSON.stringify({ ...recipe, budget: { ...recipe.budget, maxVoxels: 1 } }));
  fs.writeFileSync(path.join(directory, 'e.json'), Buffer.of(255));
  const failed = run();
  assert.equal(failed.status, 1);
  const partial = JSON.parse(failed.stdout);
  assert.deepEqual([partial.files, partial.validated, partial.compiled], [6, 3, 2]);
  assert.deepEqual(partial.assets.slice(1, 5).map(row => row.errors[0].code), ['InvalidJson', 'InvalidStructure', 'VoxelBudget', 'InvalidEncoding']);
  assert.equal(partial.assets[3].stage, 'compilation');
  assert.deepEqual(partial.compiledTotals, report.compiledTotals);
  console.log('PASS geometry inventory, deterministic work, compiler errors, timings and separate analytic controls');
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
