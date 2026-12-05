import { fields, makeLayouts, tiles } from './kernel.js';
import { initialize, permutation, verify } from './fixtures.js';

const pool = [];
const gate = new Int32Array(new SharedArrayBuffer(12));
let fixture;
let lineBytes;

function receive(worker, request) {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
    worker.onerror = event => reject(new Error(event.message || 'Worker failed'));
    worker.onmessageerror = () => reject(new Error('Invalid worker reply'));
    if (request) worker.postMessage(request);
  });
}

async function open(workers, cacheLineBytes) {
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('Expected cross-origin isolation');
  lineBytes = cacheLineBytes;
  const started = performance.now();
  await Promise.all(Array.from({ length: workers }, async () => {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'h05-native' });
    pool.push(worker);
    if (!(await receive(worker)).ready || !(await receive(worker, { kind: 'open', gate: gate.buffer })).ready) {
      throw new Error('Missing worker readiness');
    }
  }));
  return performance.now() - started;
}

async function prepare(kind, bytes) {
  const started = performance.now();
  const buffer = new SharedArrayBuffer(bytes);
  let indices = null;
  let count;
  if (kind === 'layout') {
    count = bytes / (fields * 8);
    if (!Number.isInteger(count) || count % (tiles * 8) !== 0) throw new Error('Invalid particle width');
    indices = permutation(count);
    fixture = { kind, bytes, count, layouts: makeLayouts(buffer, count) };
  } else {
    count = bytes / 4;
    fixture = { kind, bytes, count, integers: new Int32Array(buffer) };
  }
  await Promise.all(pool.map(async worker => {
    if (!(await receive(worker, { kind: 'attach', buffer, indices, count })).ready) throw new Error('Missing fixture acknowledgement');
  }));
  return performance.now() - started;
}

function jobFor(sample, worker) {
  const { count } = fixture;
  const workers = pool.length;
  const { operation, steps, atomic } = sample;
  if (sample.kind === 'counter') {
    const offset = sample.placement === 'compact-shifted' ? lineBytes / 8 : 0;
    const spacing = sample.placement === 'padded' ? 2 * lineBytes / 4 : 1;
    const lo = offset + worker * spacing;
    return { lo, hi: lo + 1, stride: 1, steps, atomic };
  }
  if (sample.placement === 'interleaved') return { lo: worker, hi: count, stride: workers, steps, atomic };
  const width = count / workers;
  return { lo: worker * width, hi: (worker + 1) * width, stride: 1, steps, atomic, operation };
}

function verifyIntegers(sample, jobs) {
  const values = fixture.integers;
  const active = sample.kind === 'counter' ? new Set(jobs.map(job => job.lo)) : null;
  if (active && active.size !== pool.length) throw new Error('Counter slots overlap');
  for (let i = 0; i < values.length; i++) {
    const expected = active && !active.has(i) ? 0 : sample.steps;
    if (values[i] !== expected) throw new Error(`Invalid int32 slot ${i} in ${sample.placement}`);
  }
  return `${active?.size ?? values.length}:${sample.steps}`;
}

async function measure(sample) {
  if (sample.kind !== fixture.kind || sample.bytes !== fixture.bytes) throw new Error('Fixture was not prepared');
  const layout = fixture.layouts?.[sample.layout];
  const preparing = performance.now();
  if (layout) initialize(layout, fixture.count);
  else fixture.integers.fill(0);
  const initializeMs = performance.now() - preparing;
  const jobs = pool.map((_, index) => jobFor(sample, index));
  for (let i = 0; i < gate.length; i++) Atomics.store(gate, i, 0);

  const start = performance.now();
  const ranges = await Promise.all(pool.map((worker, i) =>
    receive(worker, { kind: 'run', job: jobs[i], sample, workers: pool.length })));
  const e2eMs = performance.now() - start;

  const verifying = performance.now();
  if (Atomics.load(gate, 2) !== pool.length || new Set(ranges.map(range => range.executor)).size !== pool.length) {
    throw new Error('Each worker must finish its assigned range');
  }
  let updates = 0;
  for (const [i, range] of ranges.entries()) {
    const { lo, hi, stride, steps } = jobs[i];
    if (range.lo !== lo || range.hi !== hi || range.stride !== stride ||
        !Number.isFinite(range.start) || !Number.isFinite(range.durationMs) || range.durationMs < 0) {
      throw new Error(`Invalid range or clock for worker ${i}`);
    }
    updates += Math.ceil((hi - lo) / stride) * steps;
  }
  const digest = layout ? verify(layout, fixture.count, sample) : verifyIntegers(sample, jobs);
  const first = Math.min(...ranges.map(range => range.start));
  const last = Math.max(...ranges.map(range => range.start + range.durationMs));
  return {
    initializeMs, e2eMs, kernelMs: last - first, updates, digest,
    maxRangeMs: Math.max(...ranges.map(range => range.durationMs)),
    checked: fixture.count * (layout ? fields : 1),
    orderBytes: sample.order === 'random' ? fixture.count * 4 : 0,
    verifyMs: performance.now() - verifying,
    ranges: ranges.map(range => ({ ...range, start: range.start - first })),
  };
}

function close() {
  for (const worker of pool.splice(0)) worker.terminate();
}

Object.assign(globalThis, { h05: { open, prepare, measure, close } });
