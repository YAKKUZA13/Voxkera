import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { stats } from './summarize.mjs';

const [, , path, output, correctnessPath] = process.argv;
assert.ok(path && output && correctnessPath, 'Expected confirmation summary, decision output and correctness summary paths');
const summary = JSON.parse(readFileSync(path, 'utf8'));
const correctness = JSON.parse(readFileSync(correctnessPath, 'utf8'));
assert.equal(correctness.revision, summary.revision);
assert.equal(correctness.environmentId, summary.environmentId);
assert.deepEqual(correctness.failed, []);
assert.equal(correctness.correctness.checked, 94);
assert.equal(summary.expectedBlocks, 7);
assert.equal(summary.repeats, 44);
assert.deepEqual(summary.failed, [], 'Failed observations prevent the confirmation gate');

function compare(effect, absoluteLimit = null) {
  assert.equal(effect.blocks.length, 7);
  const low = absoluteLimit !== null && stats(effect.blocks.map(block => block.baseline)).p50 < 1;
  const delta = stats(effect.blocks.map(block => block.candidate - block.baseline)).p50;
  const change = effect.percentChange.p50;
  const passed = low ? delta <= absoluteLimit : change !== null && change <= 5;
  return { blocks: effect.blocks, change, delta, unit: low ? 'ms' : 'percent', limit: low ? absoluteLimit : 5, passed };
}

const rows = new Map(summary.scenarios.map(row => [row.scenario, row.variants]));
assert.deepEqual([...rows.keys()].sort(), ['W2', 'local-1', 'seam-8']);
const evidence = [];
for (const [scenario, variants] of rows) {
  const { chunk, hybrid } = variants;
  const metrics = hybrid.vsChunk;
  assert.equal(chunk.trials, 308);
  assert.equal(hybrid.trials, 308);
  assert.ok(chunk.metrics.inputWorkFrameMs.n >= 300 && hybrid.metrics.inputWorkFrameMs.n >= 300);
  const gain = {
    speedup: metrics.readyMs.ratio.p50, won: metrics.readyMs.better, blockEffects: metrics.readyMs.blocks,
    passed: metrics.readyMs.ratio.p50 >= 1.25 && metrics.readyMs.better >= 6,
  };
  const costs = Object.fromEntries([
    ['inputWorkFrameMs', 0.1], ['maxFrameGapMs', null], ['glPeakBytes', null], ['drawCalls', null],
    ...(scenario === 'W2' ? [['readyMs', null]] : []),
  ].map(([name, absolute]) => [name, compare(metrics[name], absolute)]));
  const passed = (scenario === 'W2' || gain.passed) && Object.values(costs).every(cost => cost.passed);
  evidence.push({ scenario, baselineReadyP95Ms: chunk.metrics.readyMs.p95, hybridReadyP95Ms: hybrid.metrics.readyMs.p95,
    baselineInputSamples: chunk.metrics.inputWorkFrameMs.n, hybridInputSamples: hybrid.metrics.inputWorkFrameMs.n,
    gain, costs, passed });
}

const result = {
  study: 'H24', revision: summary.revision, environmentId: summary.environmentId, question: 'Does fixed-threshold hybrid improve local mixed32 editing?',
  baseline: 'dirty chunk, transfer-packed, 2 workers', candidate: 'dirty planes with whole-chunk fallback at 35% plane coverage',
  scope: 'one 8-chunk mixed32 scene, one physical Edge/D3D11 desktop, confirmed single-voxel and 8-cell seam edits',
  decision: evidence.every(row => row.passed) ? 'opt-in' : 'reject',
  reason: evidence.every(row => row.passed)
    ? 'Both observed local edit traces clear the paired latency gate, and the W2 control clears the declared regression gate.'
    : 'At least one frozen confirmation condition failed its gate.',
  failedScenarios: evidence.filter(row => !row.passed).map(row => row.scenario),
  correctness: correctness.correctness, evidence,
  fallback: 'dirty chunk or full rebuild of affected chunk once threshold reached',
  remainingQuestions: ['portability across sizes/devices', 'full H27 default integration', 'resource trade-offs in larger real scenes'],
};
writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
