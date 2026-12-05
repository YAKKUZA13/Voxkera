import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { SourceMap } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { root } from './lib.mjs';

const { values } = parseArgs({ options: {
  input: { type: 'string' }, base: { type: 'string' }, candidate: { type: 'string' }, historical: { type: 'string' },
  rounds: { type: 'string' }, output: { type: 'string' },
} });
const input = path.resolve(root, values.input ?? 'artifacts/m0-r1');
const output = path.resolve(root, values.output ?? path.join(input, 'summary.json'));
const expectedRounds = Number(values.rounds ?? 100);
assert.ok(Number.isSafeInteger(expectedRounds) && expectedRounds > 0);
const applications = { owl: 'asset-game', models: 'character' };
const timingsManifest = JSON.parse(readFileSync(path.join(input, 'manifest.json'), 'utf8'));
const labels = timingsManifest.manifest.map(revision => revision.label);
const [baseLabel, candidateLabel] = labels.slice(-2);
const afterV07 = baseLabel === 'v06' && candidateLabel === 'v07';
const trees = {
  ...(afterV07 ? { m0: values.historical ?? '../vox-15-m0' } : {}),
  [baseLabel]: values.base ?? (afterV07 ? '../vox-15-v06' : '../m0-r1-base'),
  [candidateLabel]: values.candidate ?? (afterV07 ? '../vox-15-v07' : '../m0-r1-v06'),
};
const scenarios = timingsManifest.scenarios ?? ['shared-1', 'unique-1', 'shared-4', 'unique-4', 'shared-16', 'unique-16', 'owl'];
const rows = readFileSync(path.join(input, 'operations.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const buckets = new Map(), pairs = new Map();
const sum = values => values.reduce((total, value) => total + value, 0);

function quantiles(samples) {
  if (!samples.length) return { n: 0 };
  assert.ok(samples.every(Number.isFinite));
  const sorted = samples.toSorted((a, b) => a - b);
  const percentile = percent => sorted[Math.ceil(sorted.length * percent / 100) - 1];
  return { n: sorted.length, p50: percentile(50), p95: percentile(95), p99: percentile(99), max: sorted.at(-1) };
}
function group(map, key, value) {
  let items = map.get(key);
  if (!items) map.set(key, items = []);
  items.push(value);
}
for (const row of rows) {
  const { revision, scenario, temperature, round } = row;
  assert.ok(Number.isInteger(round) && round >= 1 && round <= expectedRounds);
  assert.ok(scenarios.includes(scenario) && ['cold', 'warm'].includes(temperature));
  group(buckets, `${scenario}:${temperature}:${revision}`, row);
  group(pairs, `${scenario}:${temperature}:${round}`, row);
}
assert.equal(buckets.size, scenarios.length * 2 * labels.length);
assert.equal(pairs.size, scenarios.length * 2 * expectedRounds);
const summary = Object.fromEntries([...buckets].sort().map(([key, group]) => {
  assert.equal(group.length, expectedRounds, key);
  const timings = Object.fromEntries(Object.keys(group[0].timings).map(metric => [
    metric, quantiles(group.map(row => row.timings[metric]).filter(Number.isFinite)),
  ]));
  const queued = group.filter(row => row.queuedBeforeAccept);
  const longTasks = group.map(row => row.batch?.load.longTasks.map(task => task.durationMs) ??
    row.events.filter(event => event.phase === 'long-task' && event.at >= row.marks.start &&
      event.at <= row.marks['ready-render']).map(event => event.durationMs));
  const startup = group.flatMap(row => row.startup ? [row.startup] : []);
  const steadyFrames = group.map(row => row.batch?.load.frames.map(frame => frame.intervalMs).filter(Number.isFinite) ??
    row.events.filter(event => event.phase === 'frame' && Number.isFinite(event.intervalMs) &&
      event.at >= row.marks.start && event.at <= row.marks['ready-render']).map(event => event.intervalMs));
  return [key, { timings, queuedInput: quantiles(queued.map(row => row.timings.input)),
    ...(group[0].scenario === 'owl' ? { cacheHits: group.filter(row => row.cacheHit).length } : {}),
    longTasks: { count: sum(longTasks.map(tasks => tasks.length)), affectedOperations: longTasks.filter(tasks => tasks.length).length,
      durations: quantiles(longTasks.flat()), totalMsPerOperation: quantiles(longTasks.map(sum)) },
    maxFrameInterval: quantiles(steadyFrames.filter(frames => frames.length).map(frames => Math.max(...frames))),
    ...(startup.length ? { startup: {
      readiness: quantiles(startup.map(marks => marks['ready-render'] - marks.start)),
      fetch: quantiles(startup.map(marks => marks['assets-fetched'] - marks.start)),
    } } : {}),
    transfer: { workerMessages: 0, workerBytes: 0,
      sourceBytes: group[0].batch ? sum(group[0].batch.jobs.map(job => job.bytes)) :
        group[0].events.find(event => event.operation === 'import').bytes,
      geometryUploadBytes: quantiles(group.map(row => row.upload.bytes)),
      drawnIndexBuffers: quantiles(group.map(row => row.upload.drawnIndexBuffers)) },
  }];
}));
const deltas = new Map(), historicalDeltas = new Map();
for (const [key, group] of pairs) {
  assert.equal(group.length, labels.length, key);
  const [base, candidate] = labels.slice(-2).map(label => group.find(row => row.revision === label));
  assert.ok(base && candidate, key);
  for (const row of group) {
    if (Boolean(row.cacheHit) === Boolean(base.cacheHit)) assert.equal(row.upload.bytes, base.upload.bytes, key);
    if (base.batch) assert.deepEqual(row.batch.output, base.batch.output, key);
  }
  groupDeltas(deltas, base, candidate);
  if (labels.length === 3) {
    const historical = group.find(row => row.revision === labels[0]);
    assert.ok(historical, key);
    groupDeltas(historicalDeltas, historical, base);
  }
}
function groupDeltas(deltas, base, candidate) {
  const key = `${base.scenario}:${base.temperature}`;
  for (const metric of ['ready', 'input', 'firstVisible']) {
    if (Number.isFinite(base.timings[metric]) && Number.isFinite(candidate.timings[metric])) {
      group(deltas, `${key}:${metric}`, candidate.timings[metric] - base.timings[metric]);
    }
  }
}
function pairedStats(samples) {
  const faster = samples.filter(value => value < 0).length;
  const ties = samples.filter(value => value === 0).length;
  const n = samples.length, fraction = faster / n, z = 1.96;
  const denominator = 1 + z * z / n;
  const centre = (fraction + z * z / (2 * n)) / denominator;
  const width = z * Math.sqrt((fraction * (1 - fraction) + z * z / (4 * n)) / n) / denominator;
  return { ...quantiles(samples), faster, ties, fasterShareWilson95: [Math.max(0, centre - width), Math.min(1, centre + width)] };
}

function readProfile(label, suffix) {
  return JSON.parse(gunzipSync(readFileSync(path.join(input, `${label}.${suffix}.gz`))));
}

function resolveFrame(tree, app) {
  const maps = new Map();
  return frame => {
    if (!frame.url?.startsWith('http') || frame.lineNumber < 0) return { name: frame.functionName || '(anonymous)', source: '' };
    const url = new URL(frame.url);
    const file = path.basename(url.pathname);
    if (!maps.has(file)) {
      const location = path.resolve(root, tree, 'examples', app, 'dist', 'assets', `${file}.map`);
      maps.set(file, existsSync(location) ? new SourceMap(JSON.parse(readFileSync(location, 'utf8'))) : undefined);
    }
    const entry = maps.get(file)?.findEntry(frame.lineNumber, frame.columnNumber);
    return { name: entry?.name ?? frame.functionName ?? '(anonymous)',
      source: entry?.originalSource?.replace(/^([.][.]\/)+/, '') ?? url.pathname,
      line: entry?.originalLine === undefined ? undefined : entry.originalLine + 1 };
  };
}

function reduceProfile(map, node, value) {
  const key = JSON.stringify(node);
  map.set(key, (map.get(key) ?? 0) + value);
}
function top(map, measure) {
  return [...map].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([frame, value]) => ({ ...JSON.parse(frame), [measure]: value }));
}

function profile(label) {
  const split = label.indexOf('-');
  const revision = label.slice(0, split), scenario = label.slice(split + 1);
  const resolve = resolveFrame(trees[revision], applications[scenario] ?? applications.models);
  const cpu = readProfile(label, 'cpuprofile');
  const heap = readProfile(label, 'heapprofile');
  const trace = readProfile(label, 'trace.json').traceEvents;
  const nodes = new Map(cpu.nodes.map(node => [node.id, resolve(node.callFrame)]));
  const cpuSources = new Map(), allocations = new Map();
  for (const [index, id] of cpu.samples.entries()) reduceProfile(cpuSources, nodes.get(id), cpu.timeDeltas[index] / 1000);
  function visit(node) {
    if (node.selfSize) reduceProfile(allocations, resolve(node.callFrame), node.selfSize);
    for (const child of node.children) visit(child);
  }
  visit(heap.head);
  const starts = trace.filter(event => event.name === 'm0-operation-start');
  const ends = trace.filter(event => event.name === 'm0-operation-end');
  assert.equal(starts.length, 2, label);
  assert.equal(ends.length, 2, label);
  function gc(start, end) {
    const labels = ['MinorGC', 'MajorGC'];
    const events = trace.filter(event => event.ph === 'X' && labels.includes(event.name) &&
      event.pid === start.pid && event.tid === start.tid && event.ts >= start.ts && event.ts < end.ts);
    const metrics = type => {
      const durations = events.filter(event => event.name === type).map(event => event.dur / 1000);
      return { count: durations.length, totalMs: sum(durations), maxMs: Math.max(0, ...durations) };
    };
    return { minor: metrics('MinorGC'), major: metrics('MajorGC') };
  }
  return { cpuTop: top(cpuSources, 'selfMs'), gc: { cold: gc(starts[0], ends[0]), warm: gc(starts[1], ends[1]) },
    sampling: { intervalBytes: 8192, samples: heap.samples.length, bytes: sum(allocations.values()), top: top(allocations, 'bytes') } };
}
const profileFiles = readdirSync(input).filter(file => file.endsWith('.cpuprofile.gz'));
const profiles = Object.fromEntries(profileFiles.map(file => {
  const label = file.slice(0, -'.cpuprofile.gz'.length);
  return [label, profile(label)];
}));
if (profileFiles.length) {
  const profileManifest = JSON.parse(readFileSync(path.join(input, 'profile-manifest.json'), 'utf8'));
  assert.deepEqual(profileManifest.manifest, timingsManifest.manifest);
  assert.deepEqual(profileManifest.environment, timingsManifest.environment);
}
writeFileSync(output, JSON.stringify({
  ...timingsManifest, rounds: expectedRounds, operations: rows.length, summary,
  pairedDeltas: Object.fromEntries([...deltas].sort().map(([key, values]) => [key, pairedStats(values)])),
  ...(historicalDeltas.size ? { historicalPairedDeltas: Object.fromEntries([...historicalDeltas].sort()
    .map(([key, values]) => [key, pairedStats(values)])) } : {}),
  profiles,
}, null, 2) + '\n');
console.log(`Summarized ${rows.length} operations and ${profileFiles.length} profile sets into ${output}`);
