import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus } from 'node:os';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { root } from '../../scripts/lib.mjs';
import { createCache, envelope, replay } from './representations.mjs';

const options = parseArgs({ options: { smoke: { type: 'boolean' }, output: { type: 'string' } } }).values;
const capacity = 256;
const blocks = options.smoke ? 1 : 7;
const variants = ['string', 'bounded-interning'];
const keyOf = ([x, y, z]) => x + ',' + y + ',' + z;

function interning(capacity) {
  const ids = new Map(), values = new Map();
  let nextId = 0, peak = 0, fallback = 0;
  const key = position => {
    const text = keyOf(position);
    return ids.get(text) ?? text;
  };
  return {
    get: position => values.get(key(position)),
    has: position => values.has(key(position)),
    set(position, _text, value) {
      const text = keyOf(position);
      let id = ids.get(text);
      if (id === undefined) {
        if (ids.size < capacity && nextId < Number.MAX_SAFE_INTEGER && !values.has(text)) {
          ids.set(text, (id = ++nextId));
          peak = Math.max(peak, ids.size);
        } else fallback++;
      }
      values.set(id ?? text, value);
    },
    delete(position) {
      const text = keyOf(position), id = ids.get(text);
      if (id !== undefined) ids.delete(text);
      return values.delete(id ?? text);
    },
    values: () => values.values(),
    status: () => ({ entries: values.size, dictionarySize: ids.size, peak, fallback, idsIssued: nextId }),
    dispose() { ids.clear(); values.clear(); },
  };
}

function fixture(cardinality, replacements) {
  const operations = [], expected = new Map();
  const coordinates = index => [index % 127 - 63, -(index % 11), Math.floor(index / 127)];
  const append = (op, index, result) => {
    const position = coordinates(index);
    operations.push([op, position, keyOf(position), result]);
  };
  for (let index = 0; index < cardinality; index++) {
    append('set', index, index + 1);
    expected.set(index, index + 1);
  }
  for (let index = 0; index < replacements; index++) {
    const added = cardinality + index;
    append('get', index, expected.get(index));
    append('delete', index, expected.delete(index));
    append('get', index, undefined);
    append('set', added, added + 1);
    expected.set(added, added + 1);
    append('has', added, true);
  }
  operations.push(['values', null, null, [...expected.values()]]);
  return operations;
}

const rows = [];
const reports = [];
for (const cardinality of [64, 256, 4096]) {
  const replacements = options.smoke ? 64 : 8192;
  const operations = fixture(cardinality, replacements);
  const bounds = envelope(operations);
  const create = variant => variant === 'string'
    ? createCache('string', bounds, true)
    : interning(capacity);
  for (const variant of variants) replay(operations, create(variant), true);
  const contract = create('bounded-interning');
  replay(operations, contract, true);
  const status = contract.status();
  assert.ok(status.peak <= capacity);
  assert.equal(status.entries, cardinality);
  assert.equal(status.dictionarySize, Math.min(capacity, cardinality));
  assert.equal(status.fallback > 0, cardinality > capacity);
  contract.dispose();
  const disposed = contract.status();
  assert.equal(disposed.entries + disposed.dictionarySize, 0);

  const ratios = [];
  for (let block = 1; block <= blocks; block++) {
    const orders = block % 2 ? variants : variants.toReversed();
    const times = {};
    for (const variant of orders) {
      const expected = replay(operations, create(variant), false);
      const start = performance.now();
      const observed = replay(operations, create(variant), false);
      const elapsedMs = performance.now() - start;
      assert.equal(observed, expected);
      times[variant] = elapsedMs;
      rows.push({ study: 'H21', scenario: 'interning-churn-' + cardinality, block, variant, outcome: 'completed',
        metrics: { elapsedMs, operations: operations.length }, correctness: { passed: true } });
    }
    ratios.push(times.string / times['bounded-interning']);
  }
  reports.push({ cardinality, replacements, operations: operations.length, status, disposed,
    medianPairedRatio: ratios.toSorted((a, b) => a - b)[Math.floor(ratios.length / 2)],
    wonBlocks: ratios.filter(ratio => ratio > 1).length });
}
const output = resolve(root, options.output ?? 'research/h21/results');
mkdirSync(output, { recursive: true });
const out = mkdtempSync(join(output, 'interning-'));
const environment = { revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  platform: process.platform, node: process.version, v8: process.versions.v8, cpu: cpus()[0]?.model, threads: availableParallelism() };
writeFileSync(join(out, 'summary.json'), JSON.stringify({ environment, capacity, blocks, reports,
  status: 'exploratory Node churn replay; no browser timing or heap comparison for this variant' }, null, 2) + '\n');
writeFileSync(join(out, 'trials.ndjson.gz'), gzipSync(rows.map(row => JSON.stringify(row) + '\n').join('')));
console.log(out);

