import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const referenceDirectory = fileURLToPath(new URL('./results/pilot-DOEG91/', import.meta.url));

function readRun(directory) {
  const config = JSON.parse(readFileSync(path.join(directory, 'config.json'), 'utf8'));
  const raw = path.join(directory, 'trials.ndjson');
  const text = existsSync(raw) ? readFileSync(raw, 'utf8') : gunzipSync(readFileSync(raw + '.gz')).toString('utf8');
  return { config, rows: text.trim().split('\n').map(line => JSON.parse(line)) };
}

function proof(row) {
  const result = {};
  if (row.model) {
    result.inputHashes = row.model.jobs.map(job => job.hash);
    result.fingerprints = row.model.fingerprints;
    result.instances = row.model.liveInstances;
    if (row.warm) result.warmFingerprints = row.warm.fingerprints;
  }
  if (row.ground) result.terrain = {
    contentHash: row.ground.audit.contentHash,
    meshHashes: row.ground.audit.meshHashes,
    pick: row.ground.pick,
  };
  if (row.active) result.zones = row.active.map(({ zone, generation }) => [zone, generation]);
  if (row.deliveries) result.deliveries = row.deliveries.map(({ index }) => index);
  return result;
}

function stats(values) {
  const samples = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  return { n: samples.length, p50: samples[Math.ceil(samples.length * .50) - 1] ?? null,
    p95: samples[Math.ceil(samples.length * .95) - 1] ?? null, max: samples.at(-1) ?? null };
}

function phaseStats(rows) {
  const metrics = rows.filter(row => row.model);
  return {
    blocks: metrics.map(row => {
      const { startedAt, readyRenderAt, load } = row.model;
      const frames = load.frames.filter(frame => Number.isFinite(frame.intervalMs) &&
        frame.start >= startedAt && frame.start <= readyRenderAt);
      return { block: row.block, firstFrameGapMs: frames[0]?.intervalMs ?? null,
        frameIntervalMs: stats(frames.map(frame => frame.intervalMs)) };
    }),
    inputDuringReadinessWork: stats(metrics.filter(row => row.metrics.inputDuringWork).map(row => row.metrics.inputToFrameMs)),
    inputOutsideReadinessWork: stats(metrics.filter(row => !row.metrics.inputDuringWork).map(row => row.metrics.inputToFrameMs)),
    ...(metrics[0]?.scenario === 'W5' && {
      inputDuringBothWorkloads: stats(metrics.filter(row => row.metrics.inputDuringBoth).map(row => row.metrics.inputToFrameMs)),
      inputOutsideCombinedWorkload: stats(metrics.filter(row => !row.metrics.inputDuringBoth).map(row => row.metrics.inputToFrameMs)),
    }),
  };
}

const requested = process.argv[2] ?? referenceDirectory;
const reference = readRun(referenceDirectory);
const candidate = readRun(requested);
for (const key of ['seed', 'model', 'relay', 'terrain', 'zones']) {
  assert.deepEqual(candidate.config[key], reference.config[key], `Fixture configuration changed: ${key}`);
}
const golden = new Map();
for (const row of reference.rows) {
  assert.equal(row.outcome, 'completed', row.fixture);
  const expected = proof(row);
  if (golden.has(row.fixture)) assert.deepEqual(expected, golden.get(row.fixture), row.fixture);
  else golden.set(row.fixture, expected);
}
assert.ok(candidate.rows.length, 'No trials to verify');
for (const row of candidate.rows) {
  assert.ok(row.outcome === 'completed' && row.correctness.passed, `${row.fixture} block ${row.block} failed`);
  assert.ok(golden.has(row.fixture), `Unknown reference fixture: ${row.fixture}`);
  assert.deepEqual(proof(row), golden.get(row.fixture), `${row.fixture} block ${row.block}: different output`);
}
const phases = Object.fromEntries([...new Set(candidate.rows.filter(row => row.model).map(row => row.fixture))]
  .map(fixture => [fixture, phaseStats(candidate.rows.filter(row => row.fixture === fixture))]));
console.log(JSON.stringify({ reference: reference.config.revision, candidate: candidate.config.revision,
  trials: candidate.rows.length, checked: [...new Set(candidate.rows.map(row => row.fixture))], phases }, null, 2));
