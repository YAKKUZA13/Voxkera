import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { programs, reference } from './programs.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h08');
const channel = option('browser', 'msedge');
const seeds = option('seeds', smoke ? '19,37' : '19,37,97,731,2027,20261201').split(',').map(Number);
const lanes = option('lanes', smoke ? '2' : '1,2,4,8').split(',').map(Number);
if (!/^[a-z0-9-]+$/u.test(tag) || !seeds.every(seed => Number.isInteger(seed) && seed > 0 && seed <= 0xffffffff) ||
    !lanes.every(count => [1, 2, 4, 8].includes(count))) throw new Error('Invalid H08 run options');

const destination = join(root, 'artifacts', tag);
const manifestText = await readFile(join(root, 'dist/build.json'), 'utf8');
const manifest = JSON.parse(manifestText);
const files = new Map();
for (const [mode, build] of Object.entries(manifest.builds)) {
  for (const [path, sha256] of Object.entries(build)) {
    const contents = await readFile(join(root, 'dist', mode, path));
    if (createHash('sha256').update(contents).digest('hex') !== sha256) throw new Error(`Build changed: ${mode}/${path}`);
    files.set(`/${mode}/${path}`, contents);
  }
}
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(destination);
await writeFile(join(destination, 'build.json'), manifestText);
const startedAt = new Date().toISOString();
const trials = [];
async function record(row) {
  trials.push(row);
  await appendFile(join(destination, 'trials.ndjson'), JSON.stringify(row) + '\n');
}

function random(seed) {
  let state = seed | 0;
  return max => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % max;
  };
}

function shuffled(count, next) {
  const order = Array.from({ length: count }, (_, index) => index);
  for (let index = order.length - 1; index > 0; index--) {
    const other = next(index + 1);
    [order[index], order[other]] = [order[other], order[index]];
  }
  return order;
}

function linearizes(history, expected) {
  const bits = history.map((_, index) => 1n << BigInt(index));
  const predecessors = history.map(op => history.reduce(
    (mask, other, index) => other.end < op.start ? mask | bits[index] : mask, 0n,
  ));
  const visited = new Set();
  function search(remaining, value) {
    if (!remaining) return value === expected;
    const key = `${remaining}/${value}`;
    if (visited.has(key)) return false;
    visited.add(key);
    return history.some(({ op, value: input, result }, index) => {
      const bit = bits[index];
      if (!(remaining & bit) || (remaining & predecessors[index])) return false;
      switch (op) {
        case 'set': return search(remaining ^ bit, input);
        case 'get': return result === value && search(remaining ^ bit, value);
        case 'delete': return result === (value !== null) && search(remaining ^ bit, null);
        case 'insert': return result === (value ?? input) && search(remaining ^ bit, result);
        default: throw new Error(`Unknown operation ${op}`);
      }
    });
  }
  return search((1n << BigInt(history.length)) - 1n, null);
}

class Watchdog extends Error {}
async function watched(promise, message, timeout = 12000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Watchdog(message)), timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

const server = createServer((request, response) => {
  const contents = files.get(request.url);
  if (!contents) {
    response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end();
    return;
  }
  response.writeHead(200, {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cache-Control': 'no-store',
    'Content-Type': request.url.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(contents);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

let browser;
async function session(mode, workers, body) {
  const context = await browser.newContext();
  const errors = [];
  try {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(String(error)));
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/${mode}/index.html`);
    assert(response?.ok(), 'Failed to load H08 browser assets');
    assert.deepEqual(errors, [], 'Browser emitted an uncaught error during load');
    const call = (name, ...parameters) => watched(
      page.evaluate(([method, args]) => globalThis.h08[method](...args), [name, parameters]), `H08 ${mode} ${name}`,
    );
    await call('open', workers);
    const result = await body(call);
    assert.deepEqual(errors, [], 'Browser emitted an uncaught error');
    return result;
  } finally {
    await context.close();
  }
}

async function check(id, input, body, verify, status = 'pass') {
  let observed;
  try {
    observed = await body();
    await verify(observed);
    await record({ id, input, status, observed });
  } catch (error) {
    await record({
      id, input, status: error instanceof Watchdog ? 'timeout' : 'fail',
      error: String(error), ...(observed === undefined ? {} : { observed }),
    });
    console.error(`${id} ${JSON.stringify(input)}: ${error}`);
    process.exitCode = 1;
  }
}

async function stress(call, count) {
  for (const seed of seeds) {
    const next = random(seed);
    const steps = 2000 + next(8000);
    await check('C01', { seed, count, steps }, () => call('counter', count, steps), ({ actual, control }) => {
      assert.equal(actual, count * steps);
      assert(control > 0 && control <= count * steps);
    });
    const kinds = ['set', 'get', 'delete', 'insert'];
    const operations = Array.from({ length: count }, (_, lane) => [
      ['set', lane + 10, lane + 1],
      ['insert', 0, lane + 1],
      [kinds[next(kinds.length)], next(2), lane + 101],
      ['delete', 0, 0],
      ['get', 0, 0],
    ]);
    const order = shuffled(count, next);
    await check('C02', { seed, count, operations, order }, () => call('map', operations, order), ({ history, entries }) => {
      assert.equal(history.length, count * operations[0].length);
      const invocationIds = new Set();
      const clock = new Set();
      for (const { lane, index, op, key, value, start, end } of history) {
        assert.deepEqual([op, key, value], operations[lane]?.[index]);
        invocationIds.add(`${lane}/${index}`);
        assert(start < end);
        clock.add(start).add(end);
      }
      assert.equal(invocationIds.size, history.length);
      assert.equal(clock.size, history.length * 2);
      const final = new Map(entries);
      assert.equal(final.size, entries.length);
      for (const key of new Set(operations.flat().map(([, key]) => key))) {
        const trace = history.filter(op => op.key === key);
        assert(linearizes(trace, final.get(key) ?? null), `No sequential history for key ${key}`);
        final.delete(key);
      }
      assert.equal(final.size, 0, 'Unexpected keys in SharedMap');
    });
    const counts = Array.from({ length: count }, () => 6 + next(smoke ? 5 : 20));
    const strides = counts.map(() => 1 + next(6));
    const slow = 1 + next(5);
    for (const capacity of [0, 1, 4]) {
      await check('C03', { seed, count, counts, strides, order, capacity, slow },
        () => call('channels', counts, strides, order, capacity, slow), values => {
          assert.equal(values.length, counts.reduce((total, length) => total + length, 0));
          const positions = counts.map(() => 0);
          for (const id of values) {
            const lane = Math.floor(id / 1000);
            assert(lane >= 0 && lane < count, `Unknown producer ${lane}`);
            assert.equal(id % 1000, positions[lane]++);
          }
          assert.deepEqual(positions, counts);
        });
    }
  }
}

async function lifecycle(call, workers) {
  for (const capacity of [1, 4]) {
    await check('C04', { capacity }, () => call('channelClose', capacity), value => {
      assert.equal(value.blocked, true);
      assert.match(value.send.error ?? '', /send on a closed channel/);
      assert.deepEqual(value.receive, [undefined, false]);
      assert.deepEqual(value.drained,
        [...Array.from({ length: capacity }, (_, index) => [index || undefined, true]), [undefined, false]]);
    });
  }
  await check('C05', { workers }, () => call('scopes'), results => {
    assert.deepEqual(results.map(row => row.completed), [3, 3, 3]);
    assert.deepEqual(results.map(row => row.branches), [1, 0, 1]);
    assert.equal(results[0].outcome.value, 17);
    assert.match(results[1].outcome.error ?? '', /h08-child-error/);
    assert.match(results[2].outcome.error ?? '', /h08-body-error/);
  });
  await check('C07', { workers }, () => call('termination', workers), value => {
    assert.match(value.queuedOutcome.error ?? '', /pool was stopped/);
    assert.match(value.activeOutcome.error ?? '', /pool was stopped/);
    assert.equal(value.queuedProgress, 0);
    assert.equal(value.staleProgress, 0);
    assert.equal(value.result, 7);
  });
  const fixture = seeds.flatMap(seed => [[seed % 1024, true], [-(seed % 1024), false]]);
  await check('C08', { fixture }, () => call('lifetime', fixture), results => {
    assert.equal(results.length, fixture.length);
    for (const [index, [value, fail]] of fixture.entries()) {
      const row = results[index];
      assert.equal(row.writer.status, fail ? 'rejected' : 'fulfilled');
      if (fail) assert.match(row.writer.error, /h08-ownership-error/);
      assert.equal(row.read, value === 0 ? 0 : value * 3);
      assert.equal(row.cleared, true);
    }
  });
}

async function compare(cases, workers) {
  const results = {};
  for (const mode of ['compiled', 'erased']) {
    results[mode] = await session(mode, workers, call => call('differential', cases));
  }
  return results;
}

async function differential(workers) {
  const cases = seeds.flatMap(seed => {
    const next = random(seed);
    return programs.flatMap((_, index) => [
      [index, next(65536) - 32768, next(32768) + 1],
      [index, next(65536) - 32768, -(next(32768) + 1)],
      [index, 0, 0],
    ]);
  });
  const equal = (actual, expected) => actual.length === expected.length &&
    actual.every((value, index) => value === expected[index]);
  await check('C12', { seeds, cases }, () => compare(cases, workers), async ({ compiled, erased }) => {
    const index = cases.findIndex((inputs, at) => {
      const expected = reference(...inputs);
      return !equal(compiled[at], expected) || !equal(erased[at], expected);
    });
    if (index < 0) return;
    let input = cases[index];
    let observed = { compiled: [compiled[index]], erased: [erased[index]] };
    for (const position of [1, 2]) {
      const original = input[position];
      for (const value of [...new Set([0, Math.sign(original), Math.trunc(original / 2)])]) {
        if (Math.abs(value) >= Math.abs(input[position])) continue;
        const candidate = [...input];
        candidate[position] = value;
        const trial = await compare([candidate], workers);
        if (!equal(trial.compiled[0], reference(...candidate)) || !equal(trial.erased[0], reference(...candidate))) {
          input = candidate;
          observed = trial;
        }
      }
    }
    const repro = { input, original: cases[index], expected: reference(...input), observed };
    await writeFile(join(destination, 'differential-repro.json'), JSON.stringify(repro, null, 2) + '\n');
    throw new Error(`Differential mismatch: ${JSON.stringify(repro)}`);
  });
}

try {
  browser = await chromium.launch({ channel, headless: true });
  const workers = Math.max(2, ...lanes);
  await writeFile(join(destination, 'environment.json'), JSON.stringify({
    experiment: 'H08', startedAt, node: process.version, browser: { channel, version: browser.version() },
    seeds, lanes, workers, smoke, lock: JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')).packages,
  }, null, 2) + '\n');
  for (const count of lanes) await session('compiled', count, call => stress(call, count));
  await session('compiled', smoke ? 1 : workers, call => lifecycle(call, smoke ? 1 : workers));
  await differential(1);
  await check('C06', { scenario: 'lock-inversion', watchdogMs: 750 }, () => session('compiled', 2, async call => {
    const completed = await call('beginDeadlock');
    const error = await watched(call('waitDeadlock'), 'lock inversion', 750).then(() => null, error => error);
    return { completed, timedOut: error instanceof Watchdog };
  }), observed => assert.deepEqual(observed, { completed: 0, timedOut: true }), 'expected_timeout');
  await record({ id: 'C09', status: 'covered_in_h07', scenario: 'cyclic references' });
  await record({ id: 'C10', status: 'covered_in_h07', scenario: 'heap exhaustion' });
  await record({ id: 'C11', status: 'unsupported', scenario: 'per-task native cancellation' });
  const counts = Object.groupBy(trials, trial => trial.status);
  const summary = Object.fromEntries(Object.entries(counts).map(([status, rows]) => [status, rows.length]));
  await writeFile(join(destination, 'summary.json'), JSON.stringify({
    startedAt, finishedAt: new Date().toISOString(), ...summary,
  }, null, 2) + '\n');
  console.log(`H08 ${tag} ${JSON.stringify(summary)}`);
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
