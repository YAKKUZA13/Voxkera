import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
assert.ok(dir, 'Usage: node pathofbydlo-summary.mjs <results-directory> [baseline-label]');
const baseline = process.argv[3] ?? 'before';
const fields = {
  firstGameFrameMs: m => m.firstGameFrameMs,
  fps: m => m.fps,
  frameP95: m => m.frameMs.p95,
  frameP99: m => m.frameMs.p99,
  worstFrame: m => m.frameMs.max,
  combatP95: m => m.combatFrameMs.p95,
  combatP99: m => m.combatFrameMs.p99,
  worstCombatFrame: m => m.combatFrameMs.max,
  firstEnemyFrameGapMs: m => m.firstEnemyFrameGapMs,
  over16_67Per1000: m => 1000 * m.over16_67 / m.frameMs.count,
  over33_33Per1000: m => 1000 * m.over33_33 / m.frameMs.count,
  inputNextFrameP95: m => m.inputToNextGameFrameMs.p95,
  movementToFrame: m => m.movementToGameFrameMs,
  simStepP95: m => m.simStepMs.p95,
  meshesP95: m => m.activeMeshes.p95,
  finalHeapMiB: m => m.finalJsHeapBytes / 1024 ** 2,
  preparedTemplates: m => m.assetPreparation?.templates,
  preparedBeforeFirst: m => m.assetPreparation?.beforeFirst,
  preparationMs: m => m.assetPreparation?.totalMs,
  postStartPreparationMaxMs: m => m.assetPreparation?.afterFirstMaxMs,
};
const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const valid = value => typeof value === 'number' && Number.isFinite(value);
const samples = Object.fromEntries(readdirSync(dir).filter(name => name.endsWith('-trials.ndjson')).map(name => {
  const arm = name.slice(0, -'-trials.ndjson'.length);
  const rows = readFileSync(join(dir, name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(new Set(rows.map(row => row.block)).size, rows.length, `Duplicate blocks in ${arm}`);
  assert.ok(rows.every(row => row.gpu && row.first > 0 && row.metrics.combatFrameMs.count > 30 &&
    row.input.some(event => event.code === 'KeyD' && event.moved) &&
    row.frames.every((frame, i) => i === 0 || frame[0] >= row.frames[i - 1][0])), `Replay invalid in ${arm}`);
  return [arm, rows];
}));
assert.ok(samples[baseline]);
const baselineEnvironment = JSON.parse(readFileSync(join(dir, `${baseline}-environment.json`), 'utf8'));
const summary = Object.fromEntries(Object.entries(samples).map(([arm, rows]) => {
  const environment = JSON.parse(readFileSync(join(dir, `${arm}-environment.json`), 'utf8'));
  for (const key of ['browser', 'viewport', 'dungeon', 'seed', 'duration', 'video']) {
    assert.deepEqual(environment[key], baselineEnvironment[key], `${arm}: ${key}`);
  }
  if (environment.nonEngineLock && baselineEnvironment.nonEngineLock) {
    assert.equal(environment.nonEngineLock, baselineEnvironment.nonEngineLock, `${arm}: non-engine dependencies`);
  } else assert.equal(environment.lock, baselineEnvironment.lock, `${arm}: lock`);
  assert.deepEqual([...new Set(rows.map(row => row.gpu))], [...new Set(samples[baseline].map(row => row.gpu))]);
  const comparisons = Object.fromEntries(Object.entries(fields).flatMap(([name, select]) => {
    const values = rows.map(row => select(row.metrics)).filter(valid);
    if (!values.length) return [];
    const pairs = rows.flatMap(row => {
      const base = samples[baseline].find(trial => trial.block === row.block);
      if (!base) return [];
      const a = select(base.metrics), b = select(row.metrics);
      return valid(a) && valid(b) ? [{ block: row.block, a, b }] : [];
    });
    const deltas = pairs.map(({ a, b }) => b - a);
    const relative = pairs.filter(({ a }) => a !== 0).map(({ a, b }) => 100 * (b - a) / a);
    return [[name, { med: median(values), min: Math.min(...values), max: Math.max(...values),
      pairedDelta: deltas.length ? median(deltas) : null,
      pairedPercent: relative.length ? median(relative) : null,
      higher: deltas.filter(n => n > 0).length, lower: deltas.filter(n => n < 0).length, pairs }]];
  }));
  return [arm, { environment, gpu: rows[0].gpu, blockCount: rows.length, comparisons }];
}));
writeFileSync(join(dir, process.argv[4] ?? 'summary.json'), JSON.stringify(summary, null, 2));
for (const [arm, { comparisons, blockCount }] of Object.entries(summary)) {
  console.log(arm, blockCount, Object.fromEntries(Object.entries(comparisons).map(([key, row]) =>
    [key, [row.med, row.pairedPercent].map(n => n === null ? null : Number(n.toFixed(2)))])));
}
