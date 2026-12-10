import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { setImmediate } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { createMasonryVoxels } from '@voxkera/voxel-core';
import { mapField, voxelBounds } from '../packages/voxel-core/dist/greedy-field.js';
import { meshGreedy } from '../packages/voxel-core/dist/voxel-greedy.js';
import { digest, fixtures, geometryDigest, masonryOptions, percentiles, voxel } from './greedy-fixtures.mjs';
import { addressingProbes, layoutComparison, scanNeighbors, storageFields, updateVoxels } from './voxel-storage-experiments.mjs';

const { values } = parseArgs({ options: { smoke: { type: 'boolean' } } });
assert.equal(typeof global.gc, 'function', 'Run with --expose-gc');
const blocks = values.smoke ? 1 : 7, repeats = values.smoke ? 2 : 5;
const cases = fixtures();
const regenerated = fixtures();
for (const [label, voxels] of Object.entries(cases)) assert.equal(digest(regenerated[label]), digest(voxels), label);
assert.notEqual(digest(cases.masonry), digest(createMasonryVoxels({ ...masonryOptions, seed: masonryOptions.seed + 1 })));
const recipeDigests = Object.fromEntries(Object.entries(cases).map(([label, voxels]) => [label, digest(voxels)]));
const paint = [.36, .44, .53];
cases['scattered-32'] = Array.from({ length: 192 }, (_, i) =>
  voxel(i % 32, Math.floor(i / 32) * 5, (i * 13 + Math.floor(i / 32) * 5) % 32, paint, i % 4));
cases['distant'] = Array.from({ length: 128 }, (_, i) =>
  voxel(i % 16 + Math.floor(i / 16) * 2 ** 25 - 2 ** 40, (i >> 2) % 4, -(i >> 4) * 2 ** 27, paint, i % 4));
cases['palette-1024'] = Array.from({ length: 1024 }, (_, i) =>
  voxel(i % 16, (i >> 4) % 8, i >> 7, [i / 2048, .4, .55], i + 32768));
const factories = { map: mapField, ...storageFields };

function measure(run) {
  const start = performance.now(), result = run();
  return { ms: performance.now() - start, result };
}

function memoryMeasure(make, voxels) {
  const copies = Math.max(4, Math.min(24, Math.ceil(64000 / voxels)));
  global.gc();
  const before = process.memoryUsage();
  const retained = Array.from({ length: copies }, make);
  global.gc();
  const after = process.memoryUsage();
  return { copies, observedHeapBytesPerVoxel: (after.heapUsed - before.heapUsed) / copies / voxels,
    observedArrayBufferBytesPerVoxel: (after.arrayBuffers - before.arrayBuffers) / copies / voxels,
    ...retained.at(-1).stats() };
}

async function observeGc(build, iterations) {
  const events = [];
  const observer = new PerformanceObserver(entries => { events.push(...entries.getEntries()); });
  observer.observe({ entryTypes: ['gc'] });
  try {
    global.gc();
    await setImmediate();
    await setImmediate();
    const startedAt = performance.now();
    for (let i = 0; i < iterations; i++) build();
    const elapsedMs = performance.now() - startedAt;
    await setImmediate();
    await setImmediate();
    const gc = events.filter(event => event.startTime >= startedAt && event.startTime <= startedAt + elapsedMs);
    return { iterations, elapsedMs, count: gc.length, totalMs: gc.reduce((sum, event) => sum + event.duration, 0) };
  } finally {
    observer.disconnect();
  }
}

const summary = { schemaVersion: 1, recordedAt: new Date().toISOString(), blocks, repeats, recipeDigests,
  environment: { node: process.version, os: os.version(), cpu: os.cpus()[0].model, arch: os.arch() }, fixtures: {} };
for (const [label, voxels] of Object.entries(cases)) {
  const bounds = voxelBounds(voxels);
  const modes = bounds.volume <= 128 ** 3 ? Object.keys(factories) : ['map', 'chunked', 'hybrid'];
  const hash = geometryDigest(meshGreedy(voxels, false, { field: mapField }));
  const probes = addressingProbes(voxels);
  const control = mapField(voxels, bounds);
  const expectedScan = scanNeighbors(control, probes, false), expectedUpdates = updateVoxels(control, probes);
  const byMode = Object.fromEntries(modes.map(mode => [mode, []]));
  for (let block = 0; block < blocks; block++) {
    for (let order = 0; order < modes.length; order++) {
      const mode = modes[(block + order) % modes.length];
      const field = factories[mode], make = () => field(voxels, bounds);
      const mesh = () => meshGreedy(voxels, false, { field });
      assert.equal(geometryDigest(mesh()), hash, `${label}: ${mode}`);
      const storage = make();
      const trials = [];
      for (let i = 0; i < repeats; i++) {
        const meshMs = measure(mesh).ms, buildMs = measure(make).ms;
        const sequential = measure(() => scanNeighbors(storage, probes, false));
        const random = measure(() => scanNeighbors(storage, probes, true));
        const update = measure(() => updateVoxels(storage, probes));
        assert.equal(sequential.result, expectedScan);
        assert.equal(random.result, expectedScan);
        assert.equal(update.result, expectedUpdates);
        trials.push({ meshMs, buildMs, sequentialMs: sequential.ms, randomMs: random.ms, updateMs: update.ms });
      }
      byMode[mode].push(trials);
    }
  }
  summary.fixtures[label] = { voxels: voxels.length, bounds: bounds.size, volume: bounds.volume, hash, probes: probes.points.length, modes: {} };
  for (const mode of modes) {
    const field = factories[mode], trials = byMode[mode];
    const stats = Object.fromEntries(Object.keys(trials[0][0]).map(key => [key, percentiles(trials.flat().map(row => row[key]))]));
    const paired = trials.map((rows, block) => percentiles(byMode.map[block].map(row => row.meshMs)).p50 /
      percentiles(rows.map(row => row.meshMs)).p50);
    summary.fixtures[label].modes[mode] = { ...stats, meshesPerSecond: 1000 / stats.meshMs.p50,
      bytesPerVoxel: field(voxels, bounds).stats().typedBytes / voxels.length,
      memory: memoryMeasure(() => field(voxels, bounds), voxels.length),
      paired: { p50: percentiles(paired).p50, wins: paired.filter(ratio => ratio > 1).length },
      gc: await observeGc(() => meshGreedy(voxels, false, { field }), values.smoke ? 4 : 30), trials };
  }
  console.log(`${label}: ${modes.join(', ')} passed mesh, neighbor and edit checks`);
}
summary.layouts = layoutComparison(blocks, values.smoke);

const folder = 'artifacts/optimization/voxel-storage';
mkdirSync(folder, { recursive: true });
const output = mkdtempSync(path.join(folder, 'run-'));
writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(output);
