// Run all browser scenarios, or independently verify an existing set of captures.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { root, readJson } from '../scripts/lib.mjs';
import { decodePng } from '../scripts/png-visual-gate.cjs';
import { RecipeStore } from '../examples/character/src/recipe-store.ts';
import { ReviewProject } from '../examples/character/src/review-project.ts';

const hash = data => createHash('sha256').update(data).digest('hex');
const parent = path.join(root, 'artifacts/ai-native');
fs.mkdirSync(parent, { recursive: true });
const base = process.argv[2] ?? fs.mkdtempSync(path.join(parent, 'correction-test-'));
const gameKnight = process.argv[3];
for (const scenario of gameKnight ? ['narrow'] : ['narrow', 'control', 'regression']) {
  const out = gameKnight ? base : path.join(base, scenario);
  if (!process.argv[2]) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/ai-native/correction-cli.mjs',
      '--scenario', scenario, '--out', out], { cwd: root, encoding: 'utf8', timeout: 1000000 });
    assert.equal(result.status, scenario === 'regression' ? 2 : 0, result.error?.message || result.stderr || result.stdout);
  }
  const report = readJson(path.join(out, 'summary.json'));
  const { project } = await ReviewProject.open(fs.readFileSync(path.join(out, 'knight.review-project.json'), 'utf8'));
  assert.equal(project.decisionState, 'notReviewed');
  assert.equal(project.snapshot.corrections.used, report.attemptsUsed);
  assert.equal(project.snapshot.source.sha256, report.after.hash);
  assert.equal(hash(fs.readFileSync(path.join(out, 'asset.json'))), report.after.hash);
  assert.equal(report.scenario, scenario);
  assert.equal(report.humanApproval, 'notEvaluated');
  const { reference, before, after, journal } = report;
  function mask(evidence, sourceHash) {
    const manifest = readJson(path.join(out, evidence.manifest));
    assert.equal(manifest.rendered, true);
    assert.equal(manifest.compiled, true);
    assert.equal(manifest.humanApproval, 'notEvaluated');
    assert.equal(manifest.sourceHash, sourceHash);
    assert.equal(hash(fs.readFileSync(path.join(out, path.dirname(evidence.manifest), 'recipe.json'))), sourceHash);
    assert.equal(manifest.profileHash, reference.profileHash);
    assert.equal(manifest.profile.version, gameKnight ? 'shoulder-rest-v1' : 'capture-review-v1');
    assert.equal(manifest.captures.length, gameKnight ? 3 : 27);
    const front = manifest.captures.find(c => c.category === 'views' && c.view === 'front' && c.pass === 'silhouette');
    const neutral = manifest.captures.find(c => c.category === 'views' && c.view === 'front' && c.pass === 'neutral');
    assert.equal(hash(fs.readFileSync(path.join(out, evidence.neutral))), neutral.sha256);
    assert.deepEqual(front.state.camera, reference.camera);
    assert.deepEqual(neutral.state.camera, reference.camera);
    const png = fs.readFileSync(path.join(out, evidence.silhouette));
    assert.equal(hash(png), front.sha256);
    const { pixels, channels, width, height } = decodePng(png);
    assert.deepEqual([width, height], [512, 512]);
    return Uint8Array.from({ length: width * height }, (_, i) => Number(pixels[i * channels] < 128));
  }
  const target = mask(reference, reference.sourceHash);
  const source = fs.readFileSync(gameKnight ?? path.join(root, 'examples/character/public/characters/black-gold-knight.json'), 'utf8');
  assert.equal(report.inputHash, hash(source));
  const loaded = await RecipeStore.create(source);
  assert.ok(loaded.ok);
  const { store } = loaded;
  assert.equal(store.snapshot.hash, reference.sourceHash);
  if (report.injection.length) assert.ok((await store.apply(report.injection, reference.sourceHash)).ok);
  assert.equal(store.snapshot.hash, before.hash);
  assert.equal(project.snapshot.corrections.used, journal.length);
  for (const entry of journal) {
    assert.equal(entry.fromHash, store.snapshot.hash);
    assert.equal(entry.proposal.baseHash, entry.fromHash);
    const trial = await store.apply(entry.proposal.commands, entry.proposal.baseHash);
    assert.ok(trial.ok);
    assert.equal(trial.snapshot.hash, entry.candidate.hash);
    if (entry.result === 'RolledBack') assert.ok(store.undo().ok);
    assert.equal(entry.toHash, store.snapshot.hash);
  }
  assert.equal(store.snapshot.hash, after.hash);
  // Recount the entire image independently. Any unreported change outside
  // the shoulder region would also contribute to this total.
  for (const step of [before, ...journal.map(entry => entry.candidate), after]) {
    const image = mask(step.evidence, step.hash);
    assert.equal(image.reduce((sum, pixel, i) => sum + (pixel ^ target[i]), 0), step.score.error);
    assert.equal(step.score.outside, 0);
  }
  if (scenario === 'regression') {
    assert.equal(report.reason, 'NoProgress');
    assert.equal(after.hash, before.hash);
    assert.equal(journal.length, 2);
    assert.ok(journal.every(entry => entry.result === 'RolledBack' && entry.candidate.score.error > entry.before.error));
  } else {
    assert.equal(report.reason, 'TargetReached');
    assert.equal(after.hash, reference.sourceHash);
    assert.equal(after.score.error, 0);
    assert.equal(journal.length, scenario === 'control' ? 0 : 2);
    assert.ok(journal.every(entry => entry.result === 'Accepted' && entry.candidate.score.error < entry.before.error));
  }
  console.log('PASS', scenario, before.score.error, journal.map(entry => entry.candidate.score.error), after.score.error);
}
