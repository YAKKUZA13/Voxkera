import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { reference } from '../h10/src/reference.mjs';
import { cases, profiles } from './src/protocol.mjs';

const expected = new Map(cases.map(item => {
  const { target, expected: sums } = reference(item);
  const bytes = Buffer.alloc(target.byteLength);
  target.forEach((value, i) => bytes.writeDoubleLE(value, i * 8));
  return [item.id, {
    sums, count: target.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  }];
}));

function validTime(value) {
  assert.ok(Number.isFinite(value) && value >= 0, 'Invalid timing');
}

function timing(samples) {
  const values = samples.map(item => item.elapsedMs).sort((a, b) => a - b);
  const percentile = q => values[Math.ceil(values.length * q) - 1];
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

function check(row) {
  assert.equal(row.status, 'measured', row.error?.message);
  const { capabilities, resources, backends, fatal } = row.report;
  assert.ok(!fatal, fatal?.message);
  const { coep, coop, workers } = profiles[row.profile];
  const isolated = Boolean(coop && coep);
  assert.equal(row.headers['Cross-Origin-Opener-Policy'], coop);
  assert.equal(row.headers['Cross-Origin-Embedder-Policy'], coep);
  assert.equal(row.headers['Content-Security-Policy'], workers ? undefined : "worker-src 'none'");
  assert.equal(capabilities.secure, true);
  assert.equal(capabilities.isolated, isolated);
  assert.equal(capabilities.worker.opened, workers);
  if (workers) {
    const { worker } = capabilities;
    assert.equal(worker.isolated, isolated);
    assert.equal(worker.secure, true);
    assert.equal(worker.sab, capabilities.sab);
    assert.equal(worker.atomics, capabilities.atomics);
    const shared = capabilities.sab && capabilities.atomics;
    assert.equal(worker.count, shared ? 7 : null);
    assert.equal(worker.sharedCount, shared ? 7 : null);
    validTime(worker.elapsedMs);
  }
  assert.deepEqual(resources, { withoutOptIn: coep ? 'blocked' : 'loaded', withCorp: 'loaded' });
  assert.deepEqual(backends.map(backend => backend.requested), ['scalar', 'sab', 'arv']);

  const loaded = name => row.requests.some(item => item.method === 'GET' && item.name === name);
  assert.ok(loaded('h17.html') && loaded('src/h17.mjs'));
  for (const backend of backends) {
    const { requested, selected, status, reason } = backend;
    let fallback = null;
    if (requested !== 'scalar') {
      if (!isolated) fallback = 'requires-cross-origin-isolation';
      else if (!capabilities.sab || !capabilities.atomics) fallback = 'shared-memory-primitives-unavailable';
      else if (requested === 'arv' && !capabilities.waitAsync) fallback = 'arv-requires-atomics-wait-async';
      else if (!workers) fallback = 'worker-startup-failed';
    }
    assert.equal(status, fallback ? 'fallback' : 'pass', backend.error?.message ?? backend.startupError?.message);
    assert.equal(reason, fallback);
    assert.equal(selected, fallback ? 'scalar' : requested);
    assert.equal(backend.startupError, null);
    if (fallback) assert.match(backend.ui, /Используется последовательный режим/u);
    if (selected === 'scalar') assert.equal(backend.startupMs, null);
    else validTime(backend.startupMs);
    assert.equal(backend.cases.length, cases.length);
    for (const [index, item] of backend.cases.entries()) {
      const fixture = cases[index];
      const oracle = expected.get(fixture.id);
      assert.equal(item.id, fixture.id);
      assert.deepEqual(item.checksums, oracle.sums);
      assert.equal(item.verifiedValues, oracle.count);
      assert.equal(item.sha256, oracle.sha256);
      assert.equal(item.samples.length, fixture.samples);
      validTime(item.setupMs);
      for (const sample of [item.first, ...item.samples]) {
        validTime(sample.elapsedMs);
        if (selected === 'scalar') assert.equal(sample.activeWorkers, 0);
        else assert.ok(sample.activeWorkers >= 1 && sample.activeWorkers <= fixture.lanes);
      }
    }
  }
  const sab = backends[1].selected === 'sab';
  const arv = backends[2].selected === 'arv';
  for (const name of ['src/sab.js', 'src/sab-worker.js']) assert.equal(loaded(name), sab, name);
  for (const name of ['src/arv.js', 'runtime/heap.js', 'runtime/threads-worker.js', 'runtime/modules.js']) {
    assert.equal(loaded(name), arv, name);
  }
}

export function summarize(archive) {
  assert.equal(archive.cases.length, cases.length);
  assert.deepEqual(archive.cases, cases);
  const rows = [];
  for (const browser of archive.browsers) {
    if (browser.status !== 'launched') {
      rows.push({ browser: browser.id, version: null, status: browser.status, detail: browser.error?.message });
      continue;
    }
    assert.deepEqual(browser.rows.map(row => row.profile), archive.profiles);
    for (const row of browser.rows) {
      try {
        check(row);
        const { backends, capabilities, resources } = row.report;
        const unsupported = row.profile === 'isolated' && backends.some(backend => backend.status === 'fallback');
        rows.push({ browser: browser.id, version: browser.version, profile: row.profile, status: unsupported ? 'unsupported' : 'pass',
          capabilities, resources, backends: backends.map(backend => ({
            requested: backend.requested, selected: backend.selected, reason: backend.reason, startupMs: backend.startupMs,
            cases: backend.cases.map(item => ({
              id: item.id, verifiedValues: item.verifiedValues, firstMs: item.first.elapsedMs, ...timing(item.samples),
              activeWorkers: [...new Set([item.first, ...item.samples].map(sample => sample.activeWorkers))].sort(),
            })),
          })),
        });
      } catch (error) {
        rows.push({ browser: browser.id, version: browser.version, profile: row.profile, status: 'failed',
          detail: error.message, report: row.report });
      }
    }
  }
  return {
    counts: Object.fromEntries(['pass', 'unsupported', 'not-run', 'failed'].map(status => [
      status, rows.filter(row => row.status === status).length,
    ])),
    oracles: Object.fromEntries(expected),
    rows,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  const raw = await readFile(file);
  const summary = summarize(JSON.parse(file.endsWith('.gz') ? gunzipSync(raw) : raw));
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = Number(summary.counts.failed > 0);
}
