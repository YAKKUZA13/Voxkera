import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RecipeStore, type RecipeSnapshot } from '../examples/character/src/recipe-store.js';
import { ReviewProject } from '../examples/character/src/review-project.js';
import { correctShoulder, LIMITS, measure, proposeShoulder, shoulderCommands } from '../scripts/ai-native/correction.mjs';

const loaded = await RecipeStore.create(fs.readFileSync('examples/character/public/characters/black-gold-knight.json', 'utf8'));
assert.ok(loaded.ok);
const original = loaded.store.snapshot;
async function fixture(dx = -2) {
  const store = await RecipeStore.create(original.text);
  assert.ok(store.ok);
  const edit = await store.store.apply(shoulderCommands(original.recipe, dx), original.hash);
  assert.ok(edit.ok);
  return ReviewProject.create(edit.snapshot);
}

// Synthetic mask for policy tests only. The browser test checks actual pixels.
function capture(snapshot: RecipeSnapshot) {
  const mask = new Uint8Array(512 * 512);
  const edge = shoulderCommands(snapshot.recipe, 0)[0].max[0];
  const start = 200 * 512 + 128;
  mask.fill(1, start, start + edge);
  return { sourceHash: snapshot.hash, mask, camera: { scale: 1 }, profileHash: 'test', evidence: {} };
}
const reference = capture(original);
const run = (project: ReviewProject, options = {}) => correctShoulder({ project, reference, capture, ...options });
const shift = (dx: number) => (snapshot: RecipeSnapshot, score: unknown) =>
  ({ ...proposeShoulder(snapshot, score), commands: shoulderCommands(snapshot.recipe, dx) });

const good = await fixture(), fixed = await run(good);
assert.equal(fixed.reason, 'TargetReached');
assert.equal(fixed.attemptsUsed, 2);
assert.equal(fixed.after.score.error, 0);
assert.equal(good.snapshot.source.text, original.text);
assert.equal(good.decisionState, 'notReviewed');
assert.equal(fixed.humanApproval, 'notEvaluated');
await ReviewProject.open(good.exportText());
const control = await run(await fixture(0));
assert.equal(control.attemptsUsed, 0);
assert.equal(control.reason, 'TargetReached');

const worse = await fixture(), unchanged = worse.snapshot.source;
const regression = await run(worse, { propose: shift(-1) });
assert.equal(regression.reason, 'NoProgress');
assert.equal(regression.attemptsUsed, 2);
assert.deepEqual(worse.snapshot.source, unchanged);
for (const entry of regression.journal) {
  assert.equal(entry.result, 'RolledBack');
  assert.ok(entry.candidate.score.error > entry.before.error);
  assert.equal(entry.fromHash, entry.toHash);
}
await ReviewProject.open(worse.exportText());
let first = true;
const partial = await run(await fixture(), {
  propose(snapshot: RecipeSnapshot, score: unknown) {
    const dx = first ? 1 : -1;
    first = false;
    return shift(dx)(snapshot, score);
  },
});
assert.equal(partial.reason, 'NoProgress');
assert.equal(partial.after.hash, partial.journal[0].candidate.hash);
assert.notEqual(partial.after.hash, partial.before.hash);

const stale = await run(await fixture(), { propose: () => ({ baseHash: original.hash, commands: [] }) });
assert.equal(stale.reason, 'SourceConflict');
assert.equal(stale.attemptsUsed, 0);
const racing = await fixture();
const conflict = await run(racing, { capture(snapshot: RecipeSnapshot, _asset: unknown, label: string) {
  if (label !== 'before') racing.syncSource(original, 'source', 'Manual edit while rendering');
  return capture(snapshot);
} });
assert.equal(conflict.reason, 'SourceConflict');
assert.equal(racing.snapshot.source.sha256, original.hash);
assert.equal(conflict.after.hash, original.hash);
assert.equal(conflict.after.score, null);
assert.equal(racing.snapshot.corrections.used, 0);

for (const [commands, reason] of [
  [[{ type: 'set-part-pivot', partId: 'torso', value: [1, 2, 3] }], 'UnsupportedEdit'],
  [[{ type: 'invent-geometry' }], 'UnsupportedEdit'],
  [shoulderCommands(original.recipe, 1), 'OutsideScope'],
  [[], 'NoProgress'],
] as const) {
  const result = await run(await fixture(), { propose: (s: RecipeSnapshot) => ({ baseHash: s.hash, commands }) });
  assert.equal(result.reason, reason);
  assert.equal(result.attemptsUsed, reason === 'NoProgress' ? 2 : 1);
  assert.equal(result.before.hash, result.after.hash);
}
const noOp = await run(await fixture(), { propose: shift(0) });
assert.equal(noOp.reason, 'NoProgress');
assert.equal(noOp.journal[0].result, 'NoChange');
const source = await RecipeStore.create(unchanged.text);
assert.ok(source.ok);
const constrained = structuredClone(source.store.snapshot.recipe);
constrained.budget.maxVoxels = source.asset.metrics.voxels;
const capped = await RecipeStore.create(JSON.stringify(constrained));
assert.ok(capped.ok);
const overBudget = await run(ReviewProject.create(capped.store.snapshot));
assert.equal(overBudget.reason, 'NoProgress');
assert.equal(overBudget.journal[0].result, 'VoxelBudget');
assert.equal(overBudget.after.hash, overBudget.before.hash);
const exhausted = await fixture();
for (let i = 0; i < 7; i++) exhausted.recordAgentAttempt('Earlier stage');
const limited = await run(exhausted);
assert.equal(limited.reason, 'AssetLimit');
assert.equal(limited.attemptsUsed, 8);
assert.equal(limited.journal.length, 1);
const stage = await run(await fixture(-4));
assert.equal(stage.reason, 'StageLimit');
assert.equal(stage.attemptsUsed, 3);
await assert.rejects(run(await fixture(), { limits: { ...LIMITS, stage: 4 } }), /Invalid correction limit/);
assert.throws(() => measure(reference, { ...reference, camera: { scale: 2 } }), /Incompatible/);
assert.throws(() => measure(reference, { ...reference, profileHash: 'other' }), /Incompatible/);
for (const failure of ['outside', 'stale', 'exception']) {
  const result = await run(await fixture(), { capture(snapshot: RecipeSnapshot, _asset: unknown, label: string) {
    const frame = capture(snapshot);
    if (label === 'before') return frame;
    if (failure === 'outside') frame.mask[0] = 1;
    if (failure === 'stale') frame.sourceHash = original.hash;
    if (failure === 'exception') throw new Error('No screenshot');
    return frame;
  } });
  assert.equal(result.reason, failure === 'outside' ? 'NoProgress' : 'CaptureFailed');
  assert.equal(result.after.hash, result.before.hash);
}
console.log('PASS knight correction: Studio transaction, source conflicts, scope, rollback, camera, limits and manual review');
