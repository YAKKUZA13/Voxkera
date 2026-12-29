import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { RecipeStore } from '../../examples/character/src/recipe-store.ts';
import { ReviewProject } from '../../examples/character/src/review-project.ts';
import { root } from '../lib.mjs';
import { decodePng } from '../png-visual-gate.cjs';
import { readInput, runtimeVersion } from './cli.mjs';
import { GAME_KNIGHT_HASH, correctShoulder, proposeShoulder, shoulderCommands } from './correction.mjs';
import { reviewRecipe, reviewShoulder } from './review.mjs';

const trainingSample = 'examples/character/public/characters/black-gold-knight.json';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function capture(review, out, snapshot, asset, label) {
  const result = await review({
    text: snapshot.text, asset, report: { validated: true, compiled: true, stats: asset.metrics },
  }, { out: path.join(out, label) }, runtimeVersion());
  assert.equal(result.sourceHash, snapshot.hash);
  const shot = pass => result.captures.find(c => c.category === 'views' && c.view === 'front' && c.pass === pass);
  const silhouette = shot('silhouette'), neutral = shot('neutral');
  assert.deepEqual(silhouette.state.camera, neutral.state.camera);
  const file = shot => path.join(result.output, shot.file);
  const png = fs.readFileSync(file(silhouette));
  assert.equal(hash(png), silhouette.sha256);
  const { width, height, channels, pixels } = decodePng(png);
  assert.deepEqual([width, height], [512, 512]);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) mask[i] = Number(pixels[i * channels] < 128);
  assert.ok(mask.includes(1) && mask.includes(0), 'Empty or solid silhouette');
  const evidence = {
    sourceHash: snapshot.hash, profileHash: result.profileHash, camera: silhouette.state.camera,
    manifest: path.relative(out, result.manifest), neutral: path.relative(out, file(neutral)),
    silhouette: path.relative(out, file(silhouette)), silhouetteSha256: silhouette.sha256,
  };
  return { sourceHash: snapshot.hash, profileHash: result.profileHash, camera: evidence.camera, mask, evidence };
}

async function main() {
  const { values: { scenario, out, knight } } = parseArgs({ options: {
    scenario: { type: 'string', default: 'narrow' }, out: { type: 'string' }, knight: { type: 'string' },
  } });
  if (!['narrow', 'control', 'regression'].includes(scenario) || !out || /^[a-z]+:\/\//i.test(out)) {
    throw new Error('Use --out <new-local-directory> [--scenario narrow|control|regression] [--knight <PathOfBydlo knight.json>]');
  }
  const sample = knight === undefined ? trainingSample : 'PathOfBydlo/assets/characters/knight.json';
  const input = readInput(knight ?? path.join(root, trainingSample));
  if (!input.text) throw new Error(JSON.stringify(input.report.errors));
  const loaded = await RecipeStore.create(input.text);
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
  const original = loaded.store.snapshot;
  assert.equal(original.hash, knight !== undefined ? GAME_KNIGHT_HASH : '57b417c680d1bbdc78ecc8da933cd93a618d250008fdceb6f10477fc79e3be9e',
    'Recheck the training fixture and mask alignment before using another reference');
  const directory = path.resolve(out);
  fs.mkdirSync(path.dirname(directory), { recursive: true });
  fs.mkdirSync(directory);
  const write = (file, bytes) => fs.writeFileSync(path.join(directory, file), bytes, { flag: 'wx' });
  const render = capture.bind(null, knight === undefined ? reviewRecipe : reviewShoulder, directory);
  const reference = await render(original, loaded.asset, 'reference');
  const injection = scenario === 'control' ? [] : shoulderCommands(original.recipe, -2);
  if (injection.length) {
    const injected = await loaded.store.apply(injection, original.hash);
    if (!injected.ok) throw new Error(JSON.stringify(injected.errors));
  }
  const project = ReviewProject.create(loaded.store.snapshot);
  const report = await correctShoulder({
    project, reference, capture: render,
    propose: scenario === 'regression' ? (snapshot, score) => ({
      ...proposeShoulder(snapshot, score), commands: shoulderCommands(snapshot.recipe, -1),
    }) : proposeShoulder,
  });
  const summary = { version: 'knight-correction-v1', scenario, sample, inputHash: hash(input.text), injection, ...report };
  assert.equal(project.snapshot.source.sha256, report.after.hash);
  write('asset.json', project.snapshot.source.text);
  write('knight.review-project.json', project.exportText());
  write('summary.json', JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ summary: path.join(directory, 'summary.json'), status: report.status, reason: report.reason,
    before: report.before.score, after: report.after.score, attempts: report.attemptsUsed, humanApproval: report.humanApproval }));
  if (report.status === 'needs-input') process.exitCode = 2;
}

try { await main(); }
catch (error) {
  console.error(JSON.stringify({ error: error.message, code: error.code, humanApproval: 'notEvaluated' }));
  process.exitCode = 1;
}
