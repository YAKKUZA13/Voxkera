import { meshJob, quadWords, wallTime } from './mesh.mjs';
import { accept, makeWorld, toggleSeam } from './world.mjs';

let closeBackend;
let send;
let width;
let world;
let published;

async function open(mode, workers) {
  if (!crossOriginIsolated) throw new Error('H11 requires cross-origin isolation');
  const begin = wallTime();
  width = mode === 'seq' ? 1 : workers;
  let imported = begin;
  if (mode === 'arv') {
    await import('../runtime/heap.js');
    const { run, start, stop } = await import('../runtime/browser.js');
    const { executeArv } = await import('./arv-job.js');
    imported = wallTime();
    await start({ workers });
    send = job => run(executeArv, { ...job, halo: Array.from(job.halo) });
    closeBackend = stop;
  } else if (mode === 'transfer') {
    const pool = Array.from({ length: workers }, () => new Worker(new URL('./native-worker.mjs', import.meta.url), { type: 'module' }));
    closeBackend = () => pool.forEach(worker => worker.terminate());
    await Promise.all(pool.map(worker => new Promise((resolve, reject) => {
      worker.onmessage = event => event.data === 'ready' ? resolve() : reject(new Error('Worker not ready'));
      worker.onerror = event => reject(new Error(event.message));
    })));
    send = (job, lane) => new Promise((resolve, reject) => {
      const worker = pool[lane];
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessageerror = () => reject(new Error('Worker reply could not be decoded'));
      worker.postMessage(job, [job.halo.buffer]);
      if (job.halo.byteLength !== 0) reject(new Error('Worker input did not transfer ownership'));
    });
  } else if (mode === 'seq') {
    send = job => ({ ...meshJob(job), ready: wallTime() });
    closeBackend = () => {};
  } else {
    throw new Error('Unsupported backend');
  }
  return { importMs: imported - begin, readyMs: wallTime() - begin };
}

function prepare({ side, fixture, seed }) {
  world = makeWorld(side, fixture, seed);
  published = new Map();
}

async function distribute(jobs) {
  const replies = new Array(jobs.length);
  const lanes = Math.min(width, jobs.length);
  await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
    for (let index = lane; index < jobs.length; index += lanes) {
      const result = await send(jobs[index], lane);
      replies[index] = { ...result, arrived: wallTime() };
    }
  }));
  return replies;
}

function fingerprint(values) {
  const data = values instanceof Float64Array ? values : Float64Array.from(values);
  const words = new Uint32Array(data.buffer, data.byteOffset, data.length * 2);
  let hashA = 2166136261, hashB = 0x9e3779b9;
  for (const word of words) {
    hashA = Math.imul(hashA ^ word, 16777619);
    hashB = Math.imul(hashB + word, 19349663) ^ (hashB >>> 11);
  }
  return [data.length / quadWords, hashA >>> 0, hashB >>> 0];
}

async function batch({ count, workload }) {
  const started = wallTime();
  if (workload === 'edit') toggleSeam(world);
  const jobs = Array.from({ length: count }, (_, id) => world.prepare(id));
  const prepared = wallTime();
  const results = await distribute(jobs);
  const delivered = wallTime();
  let accepted = 0;
  for (const [id, result] of results.entries()) {
    if (result.id !== id || result.geometry.length % quadWords) throw new Error('Invalid mesh envelope');
    if (accept(world, result, published)) accepted++;
  }
  const done = wallTime();
  if (accepted !== count) throw new Error('Benchmark rejected fresh results');
  return {
    endToEndMs: done - started, prepMs: prepared - started, dispatchMs: delivered - prepared,
    kernelSpanMs: Math.max(...results.map(row => row.ready)) - Math.min(...results.map(row => row.started)),
    deliveryTailMs: delivered - Math.max(...results.map(row => row.ready)),
    publishMs: done - delivered,
    meshWorkMs: results.reduce((sum, row) => sum + row.meshMs, 0),
    clipWorkMs: results.reduce((sum, row) => sum + row.clipMs, 0),
    unpackWorkMs: results.reduce((sum, row) => sum + row.unpackMs, 0),
    replyBytes: results.reduce((sum, row) => sum + row.geometry.length * 8, 0),
    accepted,
    signatures: results.map(row => fingerprint(row.geometry)),
  };
}

async function races(side) {
  const cases = [
    { name: 'center', id: 0, at: [side - 1, 2, 1], stale: true },
    { name: 'side-neighbor', id: 0, at: [side, 2, 1], stale: true },
    { name: 'diagonal-neighbor', id: 0, at: [side, 2, side], stale: true },
    { name: 'nondependency', id: 0, at: [3 * side, 2, 1], stale: false },
  ];
  const checked = [];
  for (const entry of cases) {
    prepare({ side, fixture: 'mixed', seed: 417 });
    const [initial] = await distribute([world.prepare(entry.id)]);
    if (!accept(world, initial, published)) throw new Error('Initial mesh rejected');
    const pending = distribute([world.prepare(entry.id)]);
    world.change(...entry.at, world.read(...entry.at) === 0 ? 2 : 0);
    const [old] = await pending;
    const rejected = !accept(world, old, published);
    if (rejected !== entry.stale || (entry.stale && published.get(entry.id) !== initial)) {
      throw new Error(`Invalid publication in race ${entry.name}`);
    }
    const [fresh] = await distribute([world.prepare(entry.id)]);
    if (!accept(world, fresh, published) || published.get(entry.id) !== fresh) throw new Error('Fresh result not published');
    checked.push({ name: entry.name, rejected, retry: true, signature: fingerprint(fresh.geometry) });
  }
  return checked;
}

Object.assign(globalThis, { h11: { open, prepare, batch, races, close: () => closeBackend() } });
