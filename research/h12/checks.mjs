import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixture, gate } from './src/fixture.mjs';
import { latest, reference } from './src/oracle.mjs';

function normalize(states) {
  return states.map(({ candidates, exact }) => ({
    candidates: candidates.map(item => [item.id, item.x, item.z, item.radius]),
    exact,
  }));
}

function checked(states) {
  const rows = normalize(states);
  return {
    sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    candidates: rows.reduce((sum, state) => sum + state.candidates.length, 0),
    exactHits: rows.reduce((sum, state) => sum + state.exact.length, 0),
  };
}

export function expected(input, cache) {
  const key = [input.layout, input.size, input.seed, input.queryCount, input.singleCount].join('/');
  if (cache.has(key)) return cache.get(key);
  const { items, updates, before, after } = input.correctnessGate ? gate :
    fixture(input.layout, input.size, input.seed, input.queryCount);
  const beforeStates = reference(latest(items), before);
  const afterStates = reference(latest([...items, ...updates]), after);
  const result = {
    before: checked(beforeStates),
    after: checked(afterStates),
    single: checked(afterStates.slice(0, input.singleCount)),
  };
  cache.set(key, result);
  return result;
}

export function validate(data, input, cache) {
  assert.deepEqual(data.checks, expected(input, cache), 'Candidate order, metadata or brute force mismatch');
  assert.equal(data.singles.length, input.singleCount);
  assert.ok(data.singles.every(value => Number.isFinite(value) && value >= 0));
  assert.ok(Number.isFinite(data.startupMs) && data.startupMs >= 0);
  for (const phase of ['build', 'query', 'update', 'queryAfter']) {
    const { e2eMs, mergeMs, laneMs } = data[phase];
    assert.ok([e2eMs, mergeMs, ...laneMs].every(value => Number.isFinite(value) && value >= 0));
    const query = phase === 'query' || phase === 'queryAfter';
    const width = Math.ceil(input.queryCount / input.lanes);
    const lanes = input.mode === 'sequential' ? 1 : input.mode === 'arv-shared' && query ?
      Math.ceil(input.queryCount / width) : input.lanes;
    assert.equal(laneMs.length, lanes);
    assert.ok(Math.max(...laneMs, mergeMs) <= e2eMs + 0.1);
  }
  if (input.mode === 'arv-shared') assert.ok(data.sharedHeap?.heapBytes > 0);
  else assert.equal(data.sharedHeap, null);
}
