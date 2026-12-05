import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { blocks, checkSnapshot, gates, makeInput, modes, oracle, samples, seed, shuffled, sizes, smokeSizes, warmups, workloads } from './src/model.mjs';

const [input = 'results', output] = process.argv.slice(2);
const buildBytes = await readFile(join(input, 'build.json'));
const environmentBytes = await readFile(join(input, 'environment.json'));
const build = JSON.parse(buildBytes);
const { buildSha256, plan } = JSON.parse(environmentBytes);
assert.equal(buildSha256, createHash('sha256').update(buildBytes).digest('hex'));
for (const name of ['structs', 'structs-compiler', 'threads', 'threads-check']) {
  assert.equal(build.packages[`node_modules/@arv/${name}`].version, '0.2.0');
  assert.match(build.packages[`node_modules/@arv/${name}`].integrity, /^sha512-/u);
}
for (const workload of workloads) {
  assert.match(build.kernels.structs[workload], /\.elem\(/u);
  assert.match(build.kernels.structs[workload], /F64:/u);
  assert.match(build.kernels.arv[workload], /\w*F64\[/u);
  assert.match(build.kernels.arv[workload], /i \* 40/u);
}

const { smoke, countBlocks, countSamples, countWarmups, matrix, orderSeed } = plan;
assert.deepEqual(plan, {
  smoke, countBlocks: smoke ? 1 : blocks, countSamples: smoke ? 1 : samples, countWarmups: smoke ? 1 : warmups,
  matrix: smoke ? smokeSizes : sizes, workloads, modes, seed, orderSeed: 20261202,
});
const bytes = await readFile(join(input, 'trials.ndjson')).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return readFile(join(input, 'trials.ndjson.gz')).then(gunzipSync);
});
const rows = bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line));
let cursor = 0;
const expectedByJob = new Map();
const totals = { allocations: 0, gates: 0, warmups: 0, timedBatches: 0, verifiedValues: 0 };
const byCell = new Map();

function requireDuration(value) {
  assert.ok(Number.isFinite(value) && value >= 0);
}

function checkLayout(mode, layout, capacity) {
  assert.equal(layout.logicalBytes, capacity * 32);
  switch (mode) {
    case 'objects':
      assert.equal(layout.exactBytes, null);
      break;
    case 'typed':
      assert.equal(layout.totalBytes, 32 * capacity);
      assert.equal(layout.strideBytes, 32);
      assert.deepEqual(layout.fieldOffsets, [0, 8, 16, 24]);
      break;
    case 'structs':
      assert.equal(layout.totalBytes, 24 + 104 * capacity);
      assert.equal(layout.heapCapacity, 256 << 20);
      assert.equal(layout.arrayBlockBytes, 24 + 16 * capacity);
      assert.equal(layout.referenceSlotBytes, 16);
      assert.equal(layout.recordBlockBytes, 88);
      assert.deepEqual(layout.fieldOffsets, [24, 40, 56, 72]);
      break;
    case 'arv':
      assert.equal(layout.totalBytes, 16 + 40 * capacity);
      assert.equal(layout.heapCapacity, 256 << 20);
      assert.equal(layout.arrayHeaderBytes, 16);
      assert.equal(layout.strideBytes, 40);
      assert.deepEqual(layout.fieldOffsets, [8, 16, 24, 32]);
      break;
  }
}

function expected(capacity, job) {
  const key = JSON.stringify([capacity, job]);
  if (!expectedByJob.has(key)) {
    const { expected: values, total } = oracle(makeInput(capacity, job), job);
    expectedByJob.set(key, { value: total, digest: checkSnapshot(values, values), verifiedValues: values.length });
  }
  return expectedByJob.get(key);
}

function next(expectedFields) {
  const row = rows[cursor++];
  assert.ok(row, 'Truncated archive at row ' + cursor);
  for (const [key, value] of Object.entries(expectedFields)) {
    assert.equal(row[key], value, `Trial ${cursor} field ${key}`);
  }
  return row;
}

for (let block = 1; block <= countBlocks; block++) {
  for (const [size, passes] of shuffled(matrix, orderSeed + block * 651)) {
    for (const [order, mode] of shuffled(modes, orderSeed + block * 117 + size).entries()) {
      const match = { block, size, order, mode };
      const allocation = next({ ...match, phase: 'allocation', capacity: size + 1 });
      assert.equal(allocation.isolation.crossOriginIsolated, true);
      assert.equal(allocation.isolation.sab, 'function');
      for (const field of ['allocationMs', 'importAndSetupMs', 'initializationMs']) requireDuration(allocation[field]);
      const reference = expected(size + 1, { workload: 'position', count: size, passes: 0, seed });
      assert.equal(allocation.digest, reference.digest);
      checkLayout(mode, allocation.layout, size + 1);
      const key = JSON.stringify([size, mode]);
      if (!byCell.has(key)) byCell.set(key, { allocations: [], trials: Object.fromEntries(workloads.map(workload => [workload, []])) });
      const cell = byCell.get(key);
      cell.allocations.push(allocation);
      totals.allocations++;
      totals.verifiedValues += reference.verifiedValues;
      const verifyTrial = (phase, job, sample) => {
        const expectedValues = expected(size + 1, job);
        const row = next({ ...match, phase, sample, ...job, ...expectedValues });
        requireDuration(row.durationMs);
        totals.verifiedValues += expectedValues.verifiedValues;
        return row;
      };
      for (const [sample, job] of gates(size + 1).entries()) {
        verifyTrial('gate', job, sample);
        totals.gates++;
      }
      for (const phase of ['warmup', 'measurement']) {
        for (let sample = 0; sample < (phase === 'warmup' ? countWarmups : countSamples); sample++) {
          const order = shuffled(workloads, orderSeed + block * 123 + size * 13 + sample + (phase === 'warmup' ? 77 : 0));
          for (const workload of order) {
            const row = verifyTrial(phase, { workload, count: size, passes, seed }, sample);
            if (phase === 'warmup') totals.warmups++;
            else {
              totals.timedBatches++;
              cell.trials[workload].push(row);
            }
          }
        }
      }
    }
  }
}
assert.equal(cursor, rows.length, 'Unexpected additional records');

function quantile(values, q) {
  assert.ok(values.length);
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * q;
  const lower = sorted[Math.floor(index)];
  return lower + (sorted[Math.ceil(index)] - lower) * (index % 1);
}

function describe(observations) {
  return { n: observations.length, p50: quantile(observations, 0.5), p95: quantile(observations, 0.95) };
}

const latency = matrix.flatMap(([size, passes]) => modes.flatMap(mode => workloads.map(workload => {
  const trial = byCell.get(JSON.stringify([size, mode])).trials[workload];
  const durationMs = describe(trial.map(row => row.durationMs));
  const blockP50 = Array.from({ length: countBlocks }, (_, index) =>
    quantile(trial.filter(row => row.block === index + 1).map(row => row.durationMs), 0.5));
  return { size, passes, mode, workload, durationMs, blockP50, nsPerVisitP50: durationMs.p50 * 1e6 / (size * passes) };
})));

const allocation = matrix.flatMap(([size]) => modes.map(mode => {
  const rows = byCell.get(JSON.stringify([size, mode])).allocations;
  const measure = name => describe(rows.map(row => row[name]));
  return { size, mode, layout: rows[0].layout, allocationMs: measure('allocationMs'),
    initializationMs: measure('initializationMs'), importAndSetupMs: measure('importAndSetupMs'),
    jsHeapDeltaBytes: rows.every(row => Number.isFinite(row.jsHeapDeltaBytes)) ? measure('jsHeapDeltaBytes') : null };
}));

const comparisons = matrix.flatMap(([size]) => workloads.map(workload => {
  const byMode = Object.fromEntries(latency.filter(row => row.size === size && row.workload === workload).map(row => [row.mode, row]));
  const paired = (numerator, denominator) => {
    const ratios = byMode[numerator].blockP50.map((value, i) => value / byMode[denominator].blockP50[i]);
    return ratios.every(Number.isFinite) ? { blockRatios: ratios, median: quantile(ratios, 0.5) } : null;
  };
  return { size, workload,
    pairedStructsOverArv: paired('structs', 'arv'),
    pairedStructsOverObjects: paired('structs', 'objects'),
    pairedStructsOverTyped: paired('structs', 'typed') };
}));

const summary = { totals, quantileMethod: 'linear interpolation at q * (n - 1)', allocation, latency, comparisons };
const summaryText = JSON.stringify(summary, null, 2) + '\n';
if (output) {
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'build.json'), buildBytes);
  await writeFile(join(output, 'environment.json'), environmentBytes);
  await writeFile(join(output, 'trials.ndjson.gz'), gzipSync(bytes, { level: 9 }));
  await writeFile(join(output, 'summary.json'), summaryText);
} else {
  const saved = await readFile(join(input, 'summary.json'), 'utf8');
  assert.deepEqual(summary, JSON.parse(saved), 'Summary must match archived trials');
}
console.log(`H19 archive verified: ${rows.length} records, ${totals.timedBatches} timed batches, ${totals.verifiedValues} verified values.`);
