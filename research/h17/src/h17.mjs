import { cases } from './protocol.mjs';
import { jobsFor, seedRow, transform } from './work.js';
import { reference } from './reference.mjs';

const configuration = new URLSearchParams(location.search);
const status = document.querySelector('#status');
const message = error => ({ name: error.name, message: error.message });

async function workerProbe(sab, atomics) {
  let worker;
  let timer;
  try {
    const shared = sab && atomics ? new SharedArrayBuffer(4) : null;
    const before = performance.now();
    worker = new Worker(new URL('./probe-worker.mjs', import.meta.url), { type: 'module' });
    const reply = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Worker handshake timed out')), 4000);
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = event => {
        event.preventDefault();
        reject(new Error(event.message || 'Module worker did not load'));
      };
      worker.onmessageerror = () => reject(new Error('Invalid worker handshake'));
      worker.postMessage(shared);
    });
    const sharedCount = shared ? Atomics.load(new Int32Array(shared), 0) : null;
    return { opened: true, elapsedMs: performance.now() - before, ...reply, sharedCount };
  } catch (error) {
    return { opened: false, error: message(error) };
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}

function resourceProbe(origin, type) {
  return new Promise(resolve => {
    const image = new Image();
    const timer = setTimeout(() => resolve('timeout'), 4000);
    const finish = outcome => {
      clearTimeout(timer);
      resolve(outcome);
    };
    image.onload = () => finish('loaded');
    image.onerror = () => finish('blocked');
    image.src = new URL(type + '.png', origin);
  });
}

function scalar(size, seed) {
  const values = new Float64Array(size * 6);
  for (let i = 0; i < size; i++) values.set(seedRow(i, seed), i * 6);
  return {
    step: jobs => jobs.map(({ lo, hi, rounds }) => {
      let sum = 0;
      for (let i = lo; i < hi; i++) {
        const row = i * 6;
        const x = transform(values[row], values[row + 2], rounds);
        const y = transform(values[row + 1], values[row + 3], rounds);
        values[row + 4] = x;
        values[row + 5] = y;
        sum += x + y;
      }
      return { sum, worker: 'main' };
    }),
    snapshot: () => values,
  };
}

async function caseRun(pool, config) {
  const jobs = jobsFor(config.size, config.lanes, config.rounds);
  const { expected, target } = reference(config);
  const startSetup = performance.now();
  const fixture = await (pool ? pool.create(config.size, config.seed) : scalar(config.size, config.seed));
  const setupMs = performance.now() - startSetup;

  async function once() {
    const begin = performance.now();
    const output = await fixture.step(jobs);
    const elapsedMs = performance.now() - begin;
    if (expected.length !== output.length || output.some((lane, index) => lane.sum !== expected[index])) {
      throw new Error('Lane checksums differ from the H10 reference');
    }
    return { elapsedMs, activeWorkers: pool ? new Set(output.map(lane => lane.worker)).size : 0 };
  }

  function verifiedSnapshot() {
    const snapshot = fixture.snapshot();
    if (snapshot.length !== target.length || snapshot.some((value, index) => value !== target[index])) {
      throw new Error('Full snapshot differs from the H10 reference');
    }
    return snapshot;
  }

  const first = await once();
  verifiedSnapshot();
  for (let index = 0; index < config.warmup; index++) await once();
  const samples = [];
  for (let index = 0; index < config.samples; index++) samples.push(await once());
  const snapshot = verifiedSnapshot();
  const snapshotBytes = new ArrayBuffer(snapshot.byteLength);
  const encoded = new DataView(snapshotBytes);
  for (let i = 0; i < snapshot.length; i++) encoded.setFloat64(i * 8, snapshot[i], true);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', snapshotBytes));
  const sha256 = [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return { id: config.id, setupMs, first, samples, checksums: expected, verifiedValues: snapshot.length, sha256 };
}

function gate(requested, capabilities) {
  if (!capabilities.isolated) return 'requires-cross-origin-isolation';
  if (!capabilities.sab || !capabilities.atomics) return 'shared-memory-primitives-unavailable';
  if (requested === 'arv' && !capabilities.waitAsync) return 'arv-requires-atomics-wait-async';
  if (!capabilities.worker.opened) return 'worker-startup-failed';
  if (capabilities.worker.count !== 7 || capabilities.worker.sharedCount !== 7) return 'shared-memory-probe-failed';
  return null;
}

async function runBackend(requested, capabilities) {
  let reason = requested === 'scalar' ? null : gate(requested, capabilities);
  let pool;
  let startupMs = null;
  let startupError = null;
  let timer;
  if (requested !== 'scalar' && !reason) {
    const begin = performance.now();
    const opening = (async () => {
      if (requested === 'arv') await import('../runtime/heap.js');
      const backend = await (requested === 'arv' ? import('./arv.js') : import('./sab.js'));
      return backend.open(cases[0].lanes, false);
    })();
    try {
      pool = await Promise.race([
        opening,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Pool startup timed out')), 8000); }),
      ]);
    } catch (error) {
      opening.then(latePool => latePool.close()).catch(() => {});
      reason = 'backend-startup-failed';
      startupError = message(error);
    } finally {
      clearTimeout(timer);
      startupMs = performance.now() - begin;
    }
  }

  try {
    const selected = pool ? requested : 'scalar';
    status.textContent = reason ? `H17: ${requested} недоступен (${reason}). Используется последовательный режим.`
      : `H17: ${selected}`;
    const verified = [];
    for (const config of cases) verified.push(await caseRun(pool, config));
    return { requested, selected, status: reason ? 'fallback' : 'pass', reason, startupError, startupMs,
      ui: status.textContent, cases: verified };
  } finally {
    if (pool) await pool.close();
  }
}

async function run() {
  const capabilities = {
    secure: globalThis.isSecureContext,
    isolated: globalThis.crossOriginIsolated,
    sab: typeof SharedArrayBuffer === 'function',
    atomics: typeof Atomics === 'object',
    waitAsync: typeof globalThis.Atomics?.waitAsync === 'function',
    worker: null,
  };
  const origin = configuration.get('resources');
  const [worker, withoutOptIn, withCorp] = await Promise.all([
    workerProbe(capabilities.sab, capabilities.atomics),
    resourceProbe(origin, 'no-corp'),
    resourceProbe(origin, 'with-corp'),
  ]);
  capabilities.worker = worker;
  const backends = [];
  for (const mode of ['scalar', 'sab', 'arv']) {
    try {
      backends.push(await runBackend(mode, capabilities));
    } catch (error) {
      backends.push({ requested: mode, status: 'failed', error: message(error) });
    }
  }
  return { userAgent: navigator.userAgent, capabilities, resources: { withoutOptIn, withCorp }, backends };
}

const report = await run().catch(error => ({ fatal: message(error) }));
const sent = await fetch('report', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(report),
});
status.dataset.complete = sent.ok ? 'true' : 'false';
if (sent.ok) globalThis.chrome?.webview?.postMessage('h17-complete');
