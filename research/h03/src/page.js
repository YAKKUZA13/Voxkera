import { checksum } from './kernel.js';
import { reference } from './reference.js';

const BASE_SEED = 42;
let mode;
let pool;
let makePool;

const seedFor = (index, lane = 0) => BASE_SEED ^ Math.imul(index * 257 + lane + 1, 0x85ebca6b);

async function open(next) {
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('Expected cross-origin isolation');
  mode = next;
  const start = performance.now();
  if (mode.backend === 'arv') {
    await import('../runtime/heap.js');
    ({ makePool } = await import('./arv.js'));
  } else if (mode.backend !== 'seq') {
    ({ makePool } = await import('./native.js'));
  }
  const imported = performance.now();
  if (mode.backend === 'arv' || mode.backend === 'native') pool = await makePool(mode.workers);
  return { importMs: imported - start, readyMs: performance.now() - imported };
}

function measureMain(sample, index, group, checks) {
  const { items, grain, skewed } = sample;
  const started = performance.now();
  for (let lane = 0; lane < group; lane++) {
    checks[lane] = checksum(0, items, items, grain, skewed, seedFor(index, lane));
  }
  const duration = (performance.now() - started) / group;
  for (let lane = 0; lane < group; lane++) {
    if (checks[lane] !== reference(0, items, items, grain, skewed, seedFor(index, lane))) {
      throw new Error(`Invalid sequential checksum in request ${index}, lane ${lane}`);
    }
  }
  return { digest: checks[0], timing: [duration, 0, duration, 0, duration, 0, 0] };
}

async function measurePool(sample, index) {
  const { items, grain, skewed } = sample;
  const seed = seedFor(index);
  const jobs = Array.from({ length: mode.workers }, (_, shard) => [
    Math.floor(shard * items / mode.workers), Math.floor((shard + 1) * items / mode.workers),
    items, grain, skewed, seed,
  ]);
  const started = performance.now();
  const fresh = mode.backend === 'fresh' ? await makePool(mode.workers) : null;
  try {
    const sent = performance.now();
    const transport = fresh ?? pool;
    const results = await Promise.all(jobs.map((args, shard) => transport.send(shard, args)));
    const finished = performance.now();
    let digest = 0;
    let computeMs = 0;
    let first = Infinity;
    let last = -Infinity;
    const ids = new Set();
    for (const [shard, result] of results.entries()) {
      if (result.lo !== jobs[shard][0] || result.hi !== jobs[shard][1] ||
          result.digest !== reference(...jobs[shard]) || typeof result.executorId !== 'string' ||
          !Number.isFinite(result.start) || !Number.isFinite(result.duration) || result.duration < 0) {
        throw new Error(`Invalid worker result in request ${index}, shard ${shard}`);
      }
      first = Math.min(first, result.start);
      last = Math.max(last, result.start + result.duration);
      computeMs += result.duration;
      digest = (digest + result.digest) | 0;
      ids.add(result.executorId);
    }
    if (mode.backend !== 'arv' && ids.size !== mode.workers) throw new Error('Native pool did not use every assigned worker');
    const firstStart = first - (performance.timeOrigin + sent);
    const join = performance.timeOrigin + finished - last;
    if (firstStart < -0.02 || join < -0.02) throw new Error('Worker and page clocks are inconsistent');
    return {
      digest,
      timing: [finished - started, Math.max(firstStart, 0), last - first, Math.max(join, 0), computeMs, ids.size, fresh ? sent - started : 0],
    };
  } finally {
    fresh?.close();
  }
}

async function measure(sample, requests, clockGroup) {
  if (!mode || sample.items < Math.max(mode.workers, 1) || sample.items % 2 !== 0 ||
      !Number.isInteger(sample.grain) || sample.grain < 0) throw new Error('Invalid H03 sample');
  const timings = [];
  const checks = new Int32Array(clockGroup);
  let digest = 0x811c9dc5;
  for (let index = 0; index < requests; index++) {
    const result = mode.backend === 'seq'
      ? measureMain(sample, index, clockGroup, checks)
      : await measurePool(sample, index);
    timings.push(result.timing);
    digest = Math.imul(digest ^ result.digest, 0x01000193);
  }
  return {
    timings,
    digest: (digest >>> 0).toString(16).padStart(8, '0'),
    checked: requests * (mode.workers || clockGroup),
  };
}

function close() {
  pool?.close();
}

Object.assign(globalThis, { h03: { open, measure, close } });
