import { createMeshingJob, openMaskKernel } from './kernel.mjs';

const parallel = {
  'ts-transfer': ['ts', 4], 'wasm-worker': ['scalar', 1], 'wasm-pool': ['scalar', 4],
  'simd-pool': ['simd', 4], rayon: ['rayon', 1],
};

function openWorker() {
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  let pending;
  function finish(error, result) {
    if (!pending) return;
    const { timer, resolve, reject } = pending;
    pending = undefined;
    clearTimeout(timer);
    if (error) reject(new Error(error));
    else resolve(result);
  }
  worker.onmessage = ({ data }) => finish(data.error, data.result);
  worker.onerror = event => finish(event.message || 'V05 worker failed');
  worker.onmessageerror = () => finish('Invalid V05 worker reply');
  return {
    call(action, payload, transfer = []) {
      if (pending) throw new Error('V05 worker is busy');
      return new Promise((resolve, reject) => {
        pending = { resolve, reject, timer: setTimeout(() => finish('V05 worker timed out'), 20000) };
        try { worker.postMessage({ action, payload }, transfer); }
        catch (error) { finish(String(error)); }
      });
    },
    close() { worker.terminate(); finish('V05 worker closed'); },
  };
}

export async function openBackend(mode) {
  const start = performance.now();
  if (mode === 'ts-main' || mode === 'wasm-main') {
    const mask = mode === 'wasm-main' ? await openMaskKernel('scalar') : undefined;
    const build = createMeshingJob(mask);
    return {
      startup: { openMs: performance.now() - start, instances: mask ? [mask.cold] : [], workerCount: 0 },
      async build(inputs) { return inputs.map(build); },
      memory: () => mask?.bytes ?? 0,
      growth: () => mask?.probeGrowth(),
      close() { mask?.close(); },
    };
  }
  const [variant, count] = parallel[mode];
  const workers = Array.from({ length: count }, openWorker);
  const memory = Array(count).fill(0);
  try {
    const instances = await Promise.all(workers.map(worker => worker.call('open', variant)));
    instances.forEach((instance, i) => { memory[i] = instance.memoryBytes ?? 0; });
    return {
      startup: { openMs: performance.now() - start, instances, workerCount: count },
      async build(inputs) {
        const output = [];
        for (let i = 0; i < inputs.length; i += count) {
          const batch = inputs.slice(i, i + count).map(async (input, lane) => {
            const halo = input.halo.buffer;
            const returned = workers[lane].call('mesh', input, [halo]);
            if (halo.byteLength !== 0) throw new Error('V05 halo did not transfer');
            const result = await returned;
            memory[lane] = result.memoryBytes;
            return result;
          });
          output.push(...await Promise.all(batch));
        }
        return output;
      },
      memory: () => memory.reduce((total, bytes) => total + bytes, 0),
      growth: () => variant === 'ts' ? undefined : workers[0].call('growth'),
      close() { workers.forEach(worker => worker.close()); },
    };
  } catch (error) {
    workers.forEach(worker => worker.close());
    throw error;
  }
}
