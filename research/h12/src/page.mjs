import { makeSequential } from './local.mjs';
import { makeShards } from './shards.mjs';
import { fixture, gate } from './fixture.mjs';
import { intersects } from './oracle.mjs';

async function open(mode, lanes) {
  if (mode === 'sequential') return makeSequential();
  if (mode === 'worker-shards') return makeShards(lanes);
  if (mode !== 'arv-shared') throw new Error('Unknown experiment mode');
  await import('../runtime/heap.js');
  const { makeShared } = await import('./arv.js');
  return makeShared(lanes);
}

function normalized(item) {
  return [item.id, item.x, item.z, item.radius];
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(bytes)));
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
}

async function checked(rows, queries) {
  if (rows.length !== queries.length) throw new Error('Missing query result');
  const states = rows.map((items, i) => {
    let previous;
    for (const item of items) {
      if (previous !== undefined && previous >= item.id) throw new Error('Missing stable order or duplicate ID');
      previous = item.id;
    }
    return { candidates: items.map(normalized), exact: items.filter(item => intersects(item, queries[i])).map(item => item.id) };
  });
  return { sha256: await digest(states), candidates: states.reduce((sum, state) => sum + state.candidates.length, 0),
    exactHits: states.reduce((sum, state) => sum + state.exact.length, 0) };
}

async function timed(action) {
  const started = performance.now();
  const { rows, ...profile } = await action();
  return { rows, timing: { e2eMs: performance.now() - started, ...profile } };
}

let retained;

async function experiment(input) {
  const { mode, lanes, size, layout, seed, queryCount, singleCount, correctnessGate } = input;
  const fixtureData = correctnessGate ? gate : fixture(layout, size, seed, queryCount);
  const started = performance.now();
  const backend = await open(mode, lanes);
  const startupMs = performance.now() - started;
  try {
    const build = await timed(() => backend.change(fixtureData.items));
    const first = await timed(() => backend.query(fixtureData.before));
    const update = await timed(() => backend.change(fixtureData.updates));
    const second = await timed(() => backend.query(fixtureData.after));
    const singles = [];
    const singleRows = [];
    for (const query of fixtureData.after.slice(0, singleCount)) {
      const sample = await timed(() => backend.query([query]));
      singles.push(sample.timing.e2eMs);
      singleRows.push(sample.rows[0]);
    }
    const checks = {
      before: await checked(first.rows, fixtureData.before),
      after: await checked(second.rows, fixtureData.after),
      single: await checked(singleRows, fixtureData.after.slice(0, singleCount)),
    };
    if (input.memoryProbe) retained = backend;
    return { startupMs, build: build.timing, query: first.timing, update: update.timing,
      queryAfter: second.timing, singles, checks, sharedHeap: backend.stats?.() ?? null };
  } finally {
    if (retained !== backend) backend.close();
  }
}

globalThis.h12 = { experiment, closeMemoryProbe() {
  retained?.close();
  retained = undefined;
} };
