import { DT, SEED, STRIDE, type Fixture, type Job, type Sample } from './model.js';

type Backend = 'sab' | 'compiled' | 'erased';
type Driver = typeof import('./sab.js');
let driver: Driver;
let workers: number;
let size = 0;
let fixture: Fixture;

async function open(backend: Backend, count: number) {
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
    throw new Error('Expected cross-origin isolation and SharedArrayBuffer');
  }
  workers = count;
  const start = performance.now();
  if (backend !== 'sab') await import('@arv/threads/heap');
  driver = backend === 'sab' ? await import('./sab.js') : await import('./arv.js');
  const loaded = performance.now();
  await driver.open(count);
  await driver.settle();
  return { importMs: loaded - start, readyMs: performance.now() - loaded };
}

function seedValues(data: Float64Array, sample: Sample, verify: boolean) {
  let state = SEED;
  let digest = 0x811c9dc5;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state & 0xffff) - 0x8000;
  };
  for (let i = 0; i < sample.size; i++) {
    const base = i * STRIDE + 1;
    const x = next() / 16;
    const y = next() / 16;
    const vx = next() / 256;
    const vy = next() / 256;
    if (verify) {
      // These small binary fractions are exact even after the largest step count.
      const expectedX = x + vx * (DT * sample.steps);
      const expectedY = sample.kernel === 'particles' ? y + vy * (DT * sample.steps) : y;
      if (data[base] !== expectedX || data[base + 1] !== expectedY ||
          data[base + 2] !== vx || data[base + 3] !== vy) {
        throw new Error(`Numeric mismatch at particle ${i} in ${sample.kernel}`);
      }
      digest = Math.imul(digest ^ (expectedX * 16384), 0x01000193);
      digest = Math.imul(digest ^ (expectedY * 16384), 0x01000193);
      digest = Math.imul(digest ^ (vx * 256), 0x01000193);
      digest = Math.imul(digest ^ (vy * 256), 0x01000193);
    } else {
      data[base] = x;
      data[base + 1] = y;
      data[base + 2] = vx;
      data[base + 3] = vy;
    }
  }
  return (digest >>> 0).toString(16).padStart(8, '0');
}

async function prepare(nextSize: number) {
  const started = performance.now();
  fixture = await driver.create(nextSize);
  size = nextSize;
  return performance.now() - started;
}

async function measure(sample: Sample) {
  if (size !== sample.size) throw new Error('Fixture was not prepared');
  const begin = performance.now();
  seedValues(fixture.payload, sample, false);
  const initializeMs = performance.now() - begin;
  await driver.settle();

  const jobs: Job[] = [];
  const count = workers || 1;
  // Eight 40-byte elements are an integral number of 64-byte cache lines.
  const boundary = (i: number) => i === count ? size : Math.floor(i * size / count / 8) * 8;
  for (let i = 0; i < count; i++) {
    jobs.push({ lo: boundary(i), hi: boundary(i + 1), steps: sample.steps, kernel: sample.kernel, workers });
  }
  const started = performance.now();
  const ranges = await fixture.dispatch(jobs);
  const e2eMs = performance.now() - started;

  const verifying = performance.now();
  if (ranges.length !== count || new Set(ranges.map(range => range.id)).size !== count) {
    throw new Error('A distinct execution context is required for every range');
  }
  for (const [i, range] of ranges.entries()) {
    if (range.lo !== boundary(i) || range.hi !== boundary(i + 1) || range.hi <= range.lo ||
        !Number.isFinite(range.started) || !Number.isFinite(range.durationMs) || range.durationMs < 0) {
      throw new Error(`Invalid partition or timer at range ${i}`);
    }
  }
  const first = Math.min(...ranges.map(range => range.started));
  const latest = Math.max(...ranges.map(range => range.started + range.durationMs));
  const result = {
    initializeMs, e2eMs,
    kernelMs: latest - first,
    maxRangeMs: Math.max(...ranges.map(range => range.durationMs)),
    ranges: ranges.map(range => ({ ...range, started: range.started - first })),
    layout: fixture.layout,
    digest: seedValues(fixture.payload, sample, true),
    checkedFields: sample.size * 4,
    verifyMs: performance.now() - verifying,
  };
  return result;
}

function close() {
  driver.close();
}

Object.assign(globalThis, { h02: { open, prepare, measure, close } });
