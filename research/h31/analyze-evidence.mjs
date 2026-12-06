import assert from 'node:assert/strict';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { distribution } from './oracle.mjs';

const [primary, controlled, endurance, output] = process.argv.slice(2);
assert.ok(primary && controlled && endurance && output, 'Pass primary, controlled and endurance directories and an output JSON path');
const read = (directory, file) => JSON.parse(readFileSync(join(directory, file + '.json'), 'utf8'));

async function* completed(directory) {
  const stream = createReadStream(join(directory, 'trials.ndjson.gz')).pipe(createGunzip());
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.outcome === 'completed') yield row;
  }
}

const primaryFairness = new Map(), controlledEvents = new Map();
for await (const row of completed(primary)) {
  if (!['priority-and-aging', 'mixed', 'generation-switch'].includes(row.scenario)) continue;
  const key = row.scenario + '/' + row.variant;
  const group = primaryFairness.get(key) ?? { scenario: row.scenario, variant: row.variant, requiredOffered: 0,
    requiredPublished: 0, highP95: [], normalP95: [], rejected: 0, cancelled: 0, recoveryMs: [], reasons: {} };
  const metrics = row.metrics;
  group.requiredOffered += metrics.requiredOffered;
  group.requiredPublished += metrics.requiredPublished;
  group.rejected += metrics.rejected ?? 0;
  group.cancelled += metrics.cancelled ?? 0;
  if (Number.isFinite(metrics.recoveryMs)) group.recoveryMs.push(metrics.recoveryMs);
  if (Number.isFinite(metrics.byPriorityWaitMs.high.p95)) group.highP95.push(metrics.byPriorityWaitMs.high.p95);
  if (Number.isFinite(metrics.byPriorityWaitMs.normal.p95)) group.normalP95.push(metrics.byPriorityWaitMs.normal.p95);
  for (const [reason, count] of Object.entries(metrics.reasons)) group.reasons[reason] = (group.reasons[reason] ?? 0) + count;
  primaryFairness.set(key, group);
}
for await (const row of completed(controlled)) {
  const group = controlledEvents.get(row.scenario) ?? { scenario: row.scenario, proofRows: 0, jobs: 0,
    kind: {}, cancelStages: {}, reasons: {}, sharedReady: 0, sharedSource: 0, observedOvercommitPeak: 0, observedOvercommitDurationMs: 0 };
  group.proofRows++;
  group.jobs += row.correctness.jobs;
  group.sharedReady += row.correctness.duplicateReadyCharge;
  group.sharedSource += row.correctness.duplicateSourceCharge;
  group.observedOvercommitPeak = Math.max(group.observedOvercommitPeak, row.peaks.overcommitBytes);
  group.observedOvercommitDurationMs = Math.max(group.observedOvercommitDurationMs, row.overcommitDurationMs);
  for (const event of row.events) {
    group.kind[event.kind] = (group.kind[event.kind] ?? 0) + 1;
    if (event.reason) group.reasons[event.reason] = (group.reasons[event.reason] ?? 0) + 1;
    if (event.kind === 'cancel_requested') {
      group.cancelStages[event.physicalStage] = (group.cancelStages[event.physicalStage] ?? 0) + 1;
    }
  }
  controlledEvents.set(row.scenario, group);
}
const config = read(endurance, 'config'), arms = { actual: [], [config.longCandidate]: [] };
for await (const row of completed(endurance)) {
  assert.ok(Object.hasOwn(arms, row.variant));
  const requiredIds = row.details.events.filter(event => event.kind === 'published' && event.required)
    .map(event => JSON.stringify([event.generation, event.jobId])).sort();
  assert.equal(new Set(requiredIds).size, row.metrics.requiredPublished);
  arms[row.variant].push({ block: row.block, traceId: row.traceId, seed: row.seed, metrics: row.metrics, requiredIds });
}
const [baseline, candidate] = [arms.actual, arms[config.longCandidate]];
const min = Math.min(baseline.length, candidate.length);
const prefix = Array.from({ length: min }, (_, index) => {
  const [base, next] = [baseline[index], candidate[index]];
  assert.equal(base.block, index);
  assert.equal(next.block, index);
  assert.equal(base.traceId, next.traceId);
  assert.equal(base.seed, next.seed);
  return [base, next];
});

function effects(pairs) {
  function ratio(metric, higher) {
    const values = pairs.flatMap(([base, next]) => {
      const left = metric(base.metrics), right = metric(next.metrics);
      return left > 0 && right > 0 ? [higher ? right / left : left / right] : [];
    });
    return { ...distribution(values), wins: values.filter(value => value > 1).length };
  }
  return {
    cycles: pairs.length,
    baselineRequired: pairs.reduce((sum, [base]) => sum + base.metrics.requiredPublished, 0),
    candidateRequired: pairs.reduce((sum, [, next]) => sum + next.metrics.requiredPublished, 0),
    peakReductionRatio: ratio(metrics => metrics.peak.accountedBytes, false),
    throughputRatio: ratio(metrics => metrics.usefulThroughput, true),
    fixedInputP95Ratio: ratio(metrics => metrics.inputToFrameMs.p95, false),
  };
}
const totals = Object.fromEntries(Object.entries(arms).map(([variant, series]) => {
  const result = read(endurance, variant + '-endurance');
  assert.equal(result.outcome, 'completed');
  assert.equal(result.cycles, series.length);
  assert.ok(result.elapsedMs >= config.enduranceMs);
  const mid = Math.floor(series.length / 2);
  const overlapped = index => distribution(index.map(row => row.metrics.peak.accountedBytes));
  const checkpoints = result.samples.filter(row => !row.afterForcedGC && row.cycle > 0);
  const heapMid = Math.floor(checkpoints.length / 2);
  return [variant, {
    elapsedMs: result.elapsedMs, cycles: series.length, unpairedCycles: series.length - min,
    offered: series.reduce((sum, row) => sum + row.metrics.offered, 0),
    published: series.reduce((sum, row) => sum + (row.metrics.published ?? 0), 0),
    requiredPublished: series.reduce((sum, row) => sum + row.metrics.requiredPublished, 0),
    earlyPeakBytes: overlapped(series.slice(0, mid)), latePeakBytes: overlapped(series.slice(mid)),
    heapEarly: distribution(checkpoints.slice(0, heapMid).map(sample => sample.heap.usedSize)),
    heapLate: distribution(checkpoints.slice(heapMid).map(sample => sample.heap.usedSize)),
    heapAfterGC: result.samples.at(-1).heap.usedSize,
  }];
}));
const evidence = {
  sourceDirectories: { primary, controlled, endurance },
  primaryFairness: [...primaryFairness.values()].map(group => ({ ...group, highP95: distribution(group.highP95),
    normalP95: distribution(group.normalP95), recoveryMs: distribution(group.recoveryMs) })),
  controlledCoverage: [...controlledEvents.values()],
  endurance: { sameOfferedPrefix: effects(prefix),
    sameOfferedAndRequiredCount: effects(prefix.filter(([base, next]) => base.requiredIds.length === next.requiredIds.length)),
    sameOfferedAndRequiredResult: effects(prefix.filter(([base, next]) => base.requiredIds.length === next.requiredIds.length &&
      base.requiredIds.every((id, index) => id === next.requiredIds[index]))),
    fixedTimeTotals: totals },
};
writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
console.log(output);

