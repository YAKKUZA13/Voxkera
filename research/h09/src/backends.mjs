import { CELLS, fillLane } from './kernel.js';
import { makeGpu } from './gpu.mjs';

export async function makeBackend(mode) {
  if (mode === 'arv') {
    await import('../runtime/heap.js');
    return (await import('./arv.js')).makeArv();
  }
  if (mode === 'webgpu') return makeGpu();

  if (mode === 'main') {
    const buffers = [new Float64Array(CELLS), new Float64Array(CELLS)];
    return {
      step(slot, version, iterations, target) {
        const buffer = buffers[slot];
        const hashes = [fillLane(buffer, 0, version, iterations), fillLane(buffer, 1, version, iterations)];
        target.set(buffer);
        return hashes;
      },
      close() {},
    };
  }
  if (mode !== 'worker') throw new Error('Unknown backend');

  const dataBytes = 2 * CELLS * Float64Array.BYTES_PER_ELEMENT;
  const buffer = new SharedArrayBuffer(dataBytes + 4 * Int32Array.BYTES_PER_ELEMENT);
  const views = [new Float64Array(buffer, 0, CELLS), new Float64Array(buffer, dataBytes / 2, CELLS)];
  const stamps = new Int32Array(buffer, dataBytes);
  const workers = views.map(() => new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' }));
  function ask(worker, message) {
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessageerror = () => reject(new Error('Worker message could not be decoded'));
      worker.postMessage(message);
    });
  }
  const close = () => workers.forEach(worker => worker.terminate());
  try {
    const ready = await Promise.all(workers.map((worker, lane) => ask(worker, { buffer, lane })));
    if (!ready.every(row => row.ready)) throw new Error('Worker did not initialize');
    return {
      async step(slot, version, iterations, target) {
        const result = await Promise.all(workers.map(worker => ask(worker, { slot, version, iterations })));
        if (!result.every((row, lane) => row.version === version && Atomics.load(stamps, 2 * slot + lane) === version)) {
          throw new Error('Worker shards did not publish the same version');
        }
        target.set(views[slot]);
        return result.map(row => row.hash);
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
