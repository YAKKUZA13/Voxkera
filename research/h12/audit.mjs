import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, gunzipSync } from 'node:zlib';
import { validate } from './checks.mjs';
import { plan } from './design.mjs';
import { layouts, modes } from './src/fixture.mjs';
import { sizes } from './design.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const input = resolve(process.argv[2] ?? join(root, 'results'));
const publish = process.argv[3] === '--publish';
const sha = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(input, 'build.json'));
const build = JSON.parse(buildBytes);
const envBytes = await readFile(join(input, 'environment.json'));
const env = JSON.parse(envBytes);
assert.equal(env.experiment, 'H12');
assert.equal(sha(buildBytes), env.buildSha256);
for (const [file, hash] of Object.entries({ ...build.sourceHashes, ...env.sourceSha256 })) {
  assert.equal(sha(await readFile(join(root, file))), hash, file);
}
let raw;
try {
  raw = await readFile(join(input, 'trials.ndjson'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  raw = gunzipSync(await readFile(join(input, 'trials.ndjson.gz')));
}
const rows = raw.toString('utf8').trim().split('\n').map(line => JSON.parse(line));
const design = plan(env.smoke);
assert.deepEqual(env.design, design);
const schedule = [
  ...design.gates.map(input => ({ phase: 'gate', input })),
  ...design.measured.flat().map(input => ({ phase: 'timed', input })),
  ...design.memory.map(input => ({ phase: 'memory', input })),
];
assert.equal(rows.length, schedule.length);
const cache = new Map();
for (const [index, row] of rows.entries()) {
  assert.deepEqual({ phase: row.phase, input: row.input }, schedule[index]);
  validate(row.data, row.input, cache);
  if (row.input.mode === 'sequential') assert.equal(row.workerPeak, 0);
  if (row.input.mode === 'worker-shards') assert.equal(row.workerPeak, row.input.lanes);
  if (row.input.mode === 'arv-shared') assert.ok(row.workerPeak >= row.input.lanes);
  if (row.phase === 'memory') {
    assert.ok(row.memory.idle.status && row.memory.loaded.status);
    for (const sample of [row.memory.idle, row.memory.loaded]) {
      if (sample.status === 'ok') assert.deepEqual(sample.counters.map(row => row.pid), sample.processInfo.map(row => row.id));
    }
  } else {
    assert.equal(row.memory, null);
  }
}

function quantile(values, q) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * q) - 1];
}

function distribution(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return { min: sorted[0], median: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2, max: sorted.at(-1), n: sorted.length };
}

const phases = ['build', 'query', 'update', 'queryAfter'];
const total = row => phases.reduce((sum, phase) => sum + row.data[phase].e2eMs, 0);
const timed = rows.filter(row => row.phase === 'timed');
const conditions = [];
const paired = [];
for (const layout of layouts) {
  for (const size of env.smoke ? [72] : sizes) {
    const group = timed.filter(row => row.input.layout === layout && row.input.size === size);
    if (!group.length) continue;
    const baseline = group.filter(row => row.input.mode === 'sequential');
    for (const mode of modes) {
      const current = group.filter(row => row.input.mode === mode);
      assert.deepEqual(current.map(row => row.input.repeat), baseline.map(row => row.input.repeat));
      const timings = Object.fromEntries(phases.map(phase => [phase, {
        e2eMs: distribution(current.map(row => row.data[phase].e2eMs)),
        slowestLaneMs: distribution(current.map(row => Math.max(...row.data[phase].laneMs))),
        laneSpreadMs: distribution(current.map(row => Math.max(...row.data[phase].laneMs) - Math.min(...row.data[phase].laneMs))),
        mergeMs: distribution(current.map(row => row.data[phase].mergeMs)),
      }]));
      const singles = current.flatMap(row => row.data.singles);
      const queryCount = current[0].input.queryCount;
      conditions.push({ mode, layout, size, startupMs: distribution(current.map(row => row.data.startupMs)),
        workerPeak: Math.max(...current.map(row => row.workerPeak)),
        ...timings,
        phasesTotalMs: distribution(current.map(total)),
        phasesAndStartupMs: distribution(current.map(row => total(row) + row.data.startupMs)),
        single: { ...distribution(singles), p95Ms: quantile(singles, 0.95) },
        queryAfterPerSecondAtMedian: queryCount / timings.queryAfter.e2eMs.median * 1000,
        averageCandidates: current.reduce((sum, row) => sum + row.data.checks.after.candidates, 0) / (queryCount * current.length),
        averageExactHits: current.reduce((sum, row) => sum + row.data.checks.after.exactHits, 0) / (queryCount * current.length),
      });
      if (mode === 'sequential') continue;
      for (const phase of phases) {
        const ratios = current.map((row, i) => baseline[i].data[phase].e2eMs / row.data[phase].e2eMs);
        const speedup = distribution(ratios);
        const wins = ratios.filter(value => value > 1).length;
        paired.push({ mode, layout, size, phase, speedup, wins, passes: ratios.length === 7 && wins >= 6 && speedup.median >= 1.1 });
      }
    }
  }
}

function privateBytes(sample) {
  if (sample.status !== 'ok') return null;
  return sample.counters.reduce((sum, row) => sum + row.privateBytes, 0);
}
const memory = rows.filter(row => row.phase === 'memory').map(({ input, memory, data }) => {
  const idlePrivateBytes = privateBytes(memory.idle), loadedPrivateBytes = privateBytes(memory.loaded);
  return { mode: input.mode, layout: input.layout, size: input.size, idlePrivateBytes, loadedPrivateBytes,
    deltaPrivateBytes: loadedPrivateBytes === null || idlePrivateBytes === null ? null : loadedPrivateBytes - idlePrivateBytes,
    arvHeapBytes: data.sharedHeap?.heapBytes ?? null, status: [memory.idle.status, memory.loaded.status] };
});

const verification = {
  gate: rows.filter(row => row.phase === 'gate').length,
  timed: timed.length,
  memory: memory.length,
  checkedQueries: rows.reduce((count, row) => count + row.input.queryCount * 2 + row.input.singleCount, 0),
  candidateRows: rows.reduce((count, row) => count + Object.values(row.data.checks).reduce((sum, phase) => sum + phase.candidates, 0), 0),
};
const report = { verification, conditions, paired, memory };
if (publish) {
  assert.ok(!env.smoke, 'Publish is for the full matrix');
  const results = join(root, 'results');
  await mkdir(results, { recursive: true });
  await Promise.all([
    writeFile(join(results, 'summary.json'), JSON.stringify(report, null, 2) + '\n'),
    writeFile(join(results, 'environment.json'), envBytes),
    writeFile(join(results, 'build.json'), buildBytes),
    writeFile(join(results, 'trials.ndjson.gz'), gzipSync(raw)),
  ]);
} else {
  try {
    const existing = JSON.parse(await readFile(join(input, 'summary.json'), 'utf8'));
    assert.deepEqual(existing, report);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
console.log(JSON.stringify(verification, null, 2));
