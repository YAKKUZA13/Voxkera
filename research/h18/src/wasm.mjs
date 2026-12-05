import { seedRow } from '../src/work.js';

export async function openLocal(mode, lanes) {
  const started = performance.now();
  const pkg = await import('../wasm/' + mode + '/h18.js');
  const imported = performance.now();
  await pkg.default();
  const instantiated = performance.now();
  if (mode === 'rayon') await pkg.initThreadPool(lanes);
  const ready = performance.now();
  const memory = pkg.wasm_memory();
  const shared = typeof SharedArrayBuffer === 'function' && memory.buffer instanceof SharedArrayBuffer;
  if (shared !== (mode === 'rayon') || pkg.pool_size() !== lanes) {
    throw new Error('Wrong Wasm memory type or pool size');
  }
  let fixture;
  let size;
  const view = () => new Float64Array(memory.buffer, fixture.address(), size * 6);
  return {
    cold: {
      importMs: imported - started,
      instantiateMs: instantiated - imported,
      poolMs: ready - instantiated,
      poolSize: lanes,
      shared,
      wasmPages: memory.buffer.byteLength / 65536,
    },
    prepare(input) {
      fixture?.free();
      const started = performance.now();
      size = input.length / 6;
      fixture = new pkg.Fixture(size, lanes);
      const allocated = performance.now();
      view().set(input);
      return { allocateMs: allocated - started, copyInMs: performance.now() - allocated };
    },
    step(rounds) {
      const started = performance.now();
      fixture.compute(rounds);
      const kernelMs = performance.now() - started;
      return Array.from({ length: lanes }, (_, lane) => ({
        sum: fixture.sum(lane), worker: fixture.worker(lane), kernelMs,
      }));
    },
    snapshot() {
      const started = performance.now();
      const snapshot = view().slice();
      return { snapshot, materializeMs: performance.now() - started };
    },
    close() { fixture?.free(); },
  };
}

async function openCoordinator(lanes) {
  const worker = new Worker(new URL('./rayon-worker.mjs', import.meta.url), { type: 'module' });
  let pending;
  worker.onmessage = ({ data }) => {
    if (data.error) pending.reject(new Error(data.error));
    else pending.resolve(data.result);
  };
  worker.onerror = event => pending?.reject(new Error(event.message));
  worker.onmessageerror = () => pending?.reject(new Error('Invalid Rayon coordinator response'));
  const call = (action, payload, transfer = []) => new Promise((resolve, reject) => {
    pending = { resolve, reject };
    worker.postMessage({ action, payload }, transfer);
  });
  try {
    const cold = await call('open', lanes);
    return {
      cold,
      prepare: input => call('prepare', input, [input.buffer]),
      step: rounds => call('step', rounds),
      snapshot: () => call('snapshot'),
      close: () => worker.terminate(),
    };
  } catch (error) {
    worker.terminate();
    throw error;
  }
}

export async function openWasm(mode, lanes) {
  const backend = await (mode === 'rayon' ? openCoordinator(lanes) : openLocal(mode, lanes));
  return {
    cold: backend.cold,
    async create(size, seed) {
      const started = performance.now();
      const input = new Float64Array(size * 6);
      for (let index = 0; index < size; index++) input.set(seedRow(index, seed), index * 6);
      const seedMs = performance.now() - started;
      const parts = await backend.prepare(input);
      return {
        prep: { seedMs, ...parts },
        step: jobs => backend.step(jobs[0].rounds),
        snapshot: () => backend.snapshot(),
      };
    },
    close: backend.close,
  };
}
