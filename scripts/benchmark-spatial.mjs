import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { SpatialHashXZ } from '@voxkera/engine-terrain';
import { cellReferenceCount, cellSize, RegionalSpatialXZ, regionSize } from '../research/v16/regions.ts';
import { pickingCases } from '../research/v16/picking.ts';
import { percentiles } from './greedy-fixtures.mjs';

const { values } = parseArgs({ options: { smoke: { type: 'boolean' } } });
assert.equal(typeof global.gc, 'function', 'Run with --expose-gc');
const blocks = values.smoke ? 1 : 7, repeats = values.smoke ? 1 : 3;
const seed = 0x5ca1ab1e;
const modes = ['flat', 'owners', 'halo'];
const roundOrder = (order, block) => order.map((_, i) => order[(i + block) % order.length]);
const sha = data => createHash('sha256').update(data).digest('hex');
function random(seedValue) {
  let state = seedValue;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2 ** 32;
  };
}

function fixture(name, seedValue) {
  const next = random(seedValue);
  const hot = name === 'hot-zones';
  const count = name === 'small' ? 96 : 8192;
  const centers = hot ? [[0, 0], [64, -64], [-128, 32], [128, 160]]
    : Array.from({ length: 16 }, (_, i) => [(i % 4 - 2) * 112 + 16, (Math.floor(i / 4) - 2) * 112 + 16]);
  const shift = extent => (next() - .5) * 2 * extent;
  const center = () => centers[Math.floor(next() * centers.length)];
  const items = Array.from({ length: count }, (_, i) => {
    const [x, z] = center(), scattered = i % 10 === 0;
    const spread = scattered ? 360 : hot ? 7 : 18;
    const radius = hot && i % 13 === 0 ? 8 + next() * 4 : .25 + next() * 2.75;
    return { id: `item-${String(i).padStart(5, '0')}`, x: x + shift(spread), z: z + shift(spread), radius };
  });
  items.push({ id: 'seam', x: -0.5, z: 31.5, radius: 4 });
  const queries = {
    local: Array.from({ length: 96 }, () => {
      const [x, z] = center();
      return { x: x + shift(8), z: z + shift(8), radius: 1 + next() * 6 };
    }),
    wide: Array.from({ length: 48 }, () => {
      const [x, z] = center();
      return { x: x + shift(20), z: z + shift(20), radius: 18 + next() * 38 };
    }),
    miss: Array.from({ length: 48 }, (_, i) => ({ x: -1024 - i * 7, z: 512 + shift(80), radius: 8 + next() * 48 })),
  };
  queries.local.push({ x: 0, z: 32, radius: 0 }, { x: -4, z: 28, radius: 0 }, { x: 1, z: 32, radius: 3 });
  const edits = Array.from({ length: 64 }, (_, i) => {
    const before = items[i === 0 ? items.length - 1 : (i * 73) % count];
    return { before, after: { ...before, x: before.x + (i % 2 === 0 ? 34 : -36), z: before.z - 33.25 } };
  });
  return { items, queries, edits };
}

const build = (mode, items) => {
  const index = mode === 'flat' ? new SpatialHashXZ(cellSize) : new RegionalSpatialXZ(mode);
  for (const item of items) index.insert(item);
  return index;
};
const query = (index, { x, z, radius }) => index.query(x, z, radius);
const withinCircle = (a, b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2 <= (a.radius + b.radius) ** 2;
function sharesCell(a, b) {
  const toCell = value => Math.floor(value / cellSize);
  return ['x', 'z'].every(axis => toCell(a[axis] - a.radius) <= toCell(b[axis] + b.radius)
    && toCell(b[axis] - b.radius) <= toCell(a[axis] + a.radius));
}
const compareId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const ids = items => items.map(item => item.id);
function verify({ items, queries, edits }) {
  const indexes = modes.map(mode => build(mode, [...items].reverse()));
  const live = new Map(items.map(item => [item.id, item]));
  let probes = 0, candidates = 0, overlaps = 0;
  const fingerprints = [];
  function check(probe) {
    const expected = [...live.values()].filter(item => sharesCell(item, probe)).sort(compareId);
    const exact = ids([...live.values()].filter(item => withinCircle(item, probe)).sort(compareId));
    for (const index of indexes) {
      const found = query(index, probe);
      assert.deepEqual(found, expected);
      assert.deepEqual(ids(found.filter(item => withinCircle(item, probe))), exact);
    }
    probes++;
    candidates += expected.length;
    overlaps += exact.length;
    fingerprints.push(sha(JSON.stringify(expected)));
  }
  for (const probes of Object.values(queries)) for (const probe of probes) check(probe);
  for (const { before, after } of edits) {
    live.set(after.id, after);
    for (const index of indexes) index.insert(after);
    check(before);
    check(after);
    live.delete(after.id);
    for (const index of indexes) assert.equal(index.remove(after.id), true);
    check(after);
  }
  for (const index of indexes) {
    for (const id of live.keys()) assert.equal(index.remove(id), true);
    assert.equal(index.remove('missing'), false);
    assert.deepEqual(query(index, { x: 0, z: 0, radius: 120 }), []);
    assert.deepEqual(index.stats?.() ?? { regions: 0, itemReferences: index.size, cellReferences: 0 },
      { regions: 0, itemReferences: 0, cellReferences: 0 });
  }
  return { probes, candidates, overlaps, sha256: sha(fingerprints.join('')) };
}

const measure = run => {
  const start = performance.now(), result = run();
  return { ms: performance.now() - start, result };
};
function querySamples(index, probes) {
  let candidates = 0;
  const samples = probes.map(probe => {
    const { ms, result } = measure(() => query(index, probe));
    candidates += result.length;
    return ms;
  });
  return { samples, candidates };
}

function retainedHeap(mode, items) {
  const copies = items.length < 200 ? 32 : 4;
  return Array.from({ length: values.smoke ? 1 : 3 }, () => {
    global.gc();
    const before = process.memoryUsage().heapUsed;
    const indexes = Array.from({ length: copies }, () => build(mode, items));
    global.gc();
    const used = process.memoryUsage().heapUsed - before;
    assert.ok(query(indexes.at(-1), items[0]).length > 0);
    return used / copies;
  });
}

const raw = [];
const stats = samples => ({ ...percentiles(samples), count: samples.length });
const suite = {};
for (const [ordinal, name] of ['small', 'clusters', 'hot-zones'].entries()) {
  const input = fixture(name, seed + ordinal);
  const { items, queries, edits } = input;
  const proof = verify(input);
  const byMode = Object.fromEntries(modes.map(mode => [mode, []]));
  for (let block = 0; block < blocks; block++) {
    for (const mode of roundOrder(modes, block)) {
      global.gc();
      const { ms: buildMs, result: index } = measure(() => build(mode, items));
      const cold = measure(() => query(index, queries.local[0]));
      for (const group of Object.values(queries)) querySamples(index, group);
      // Reusing a warmed immutable index keeps edit and GC noise out of steady query samples.
      const series = {};
      for (const [kind, group] of Object.entries(queries)) {
        const samples = Array.from({ length: repeats }, () => querySamples(index, group));
        assert.ok(samples.every(sample => sample.candidates === samples[0].candidates));
        series[kind] = { samples: samples.flatMap(sample => sample.samples), candidates: samples[0].candidates };
      }
      const updateMs = edits.map(({ after }) => measure(() => index.insert(after)).ms);
      const removeMs = edits.map(({ after }) => measure(() => index.remove(after.id)).ms);
      const row = { name, mode, block, buildMs, firstQueryMs: cold.ms, series, updateMs, removeMs };
      raw.push(row);
      byMode[mode].push(row);
    }
  }
  for (const mode of modes) for (const [block, row] of byMode[mode].entries()) {
    for (const [kind, group] of Object.entries(row.series)) assert.equal(group.candidates, byMode.flat[block].series[kind].candidates);
  }
  const results = {};
  for (const mode of modes) {
    const rows = byMode[mode], index = build(mode, items);
    const memory = retainedHeap(mode, items);
    results[mode] = {
      buildMs: stats(rows.map(row => row.buildMs)), firstQueryMs: stats(rows.map(row => row.firstQueryMs)),
      updateMs: stats(rows.flatMap(row => row.updateMs)), removeMs: stats(rows.flatMap(row => row.removeMs)),
      retainedHeapBytes: { ...stats(memory), samples: memory },
      references: index.stats?.() ?? { regions: 1, itemReferences: items.length,
        cellReferences: items.reduce((count, item) => count + cellReferenceCount(item), 0) },
      queries: Object.fromEntries(Object.entries(queries).map(([kind, group]) => {
        const speedups = rows.map((row, i) => {
          const flat = stats(byMode.flat[i].series[kind].samples).p50;
          return 1 - stats(row.series[kind].samples).p50 / flat;
        });
        const diagnostic = typeof index.diagnose === 'function' ? group.map(probe => index.diagnose(probe)) : null;
        if (diagnostic) raw.push({ name, mode, kind, diagnostic });
        return [kind, { ms: stats(rows.flatMap(row => row.series[kind].samples)),
          candidates: rows[0].series[kind].candidates, pairedGain: { ...stats(speedups), wins: speedups.filter(x => x > 0).length, samples: speedups },
          diagnostic: diagnostic && Object.fromEntries(Object.keys(diagnostic[0]).map(field => [field, stats(diagnostic.map(row => row[field]))])) }];
      })),
    };
  }
  suite[name] = { items: items.length, fixtureSha256: sha(JSON.stringify(input)), proof, modes: results };
  console.log(`${name}: ${proof.probes} ordered candidate and exact-overlap checks per mode`);
}

const pick = pickingCases(random(seed + 3));
const picking = { ...pick.evidence, raysSha256: sha(JSON.stringify(pick.rays)), modes: {} };
for (let block = 0; block < blocks; block++) {
  for (const mode of roundOrder(['dda', 'slabs'], block)) {
    const cast = pick[mode];
    pick.rays.forEach(cast);
    let hits = 0;
    const samples = pick.rays.map(ray => {
      const { ms, result } = measure(() => cast(ray));
      if (result) hits++;
      return ms;
    });
    assert.equal(hits, picking.hits);
    raw.push({ name: 'picking', block, mode, samples });
  }
}
for (const mode of ['dda', 'slabs']) picking.modes[mode] = stats(raw.filter(row => row.name === 'picking' && row.mode === mode).flatMap(row => row.samples));

const folder = 'artifacts/optimization/spatial';
mkdirSync(folder, { recursive: true });
const output = mkdtempSync(path.join(folder, values.smoke ? 'smoke-' : 'run-'));
const tracked = ['package.json', 'package-lock.json', 'scripts/benchmark-spatial.mjs', 'scripts/greedy-fixtures.mjs', 'research/v16/regions.ts',
  'research/v16/picking.ts', 'examples/terrain/src/lod-audit.ts'];
const builds = ['packages/engine-terrain/dist/spatial-hash.js', 'packages/voxel-core/dist/voxel-traversal.js'];
const hashes = paths => Object.fromEntries(paths.map(file => [file, sha(readFileSync(file))]));
const summary = { schemaVersion: 1, recordedAt: new Date().toISOString(), blocks, repeats, seed, cellSize, regionSize,
  acceptance: { metric: 'steady local query p50', minimumGain: .10, minimumWinningBlocks: 6 },
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  environment: { node: process.version, os: os.version(), cpu: os.cpus()[0].model, arch: os.arch() },
  sources: hashes(tracked), build: hashes(builds), suite, picking };
writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
writeFileSync(path.join(output, 'samples.ndjson'), raw.map(row => JSON.stringify(row)).join('\n') + '\n');
console.log(`picking: ${picking.rays} picks, ${picking.segments} finite segments, ${picking.curatedChecks} curated checks`);
console.log(output);
