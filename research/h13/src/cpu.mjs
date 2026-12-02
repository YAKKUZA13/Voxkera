import { DIMENSIONS } from './fixture.mjs';
import { makeEvaluator } from './kernel.js';

export function makeSequential(f32) {
  const evaluate = makeEvaluator(f32 ? Math.fround : value => value);
  return {
    prepare(curve, count) {
      const output = f32 ? new Float32Array(count * DIMENSIONS) : new Float64Array(count * DIMENSIONS);
      return {
        step(input) {
          const start = performance.now();
          evaluate(curve.knots, curve.controls, input, output, curve.degree, 0, count);
          const kernelMs = performance.now() - start;
          return { output, totalMs: kernelMs, uploadMs: 0, deliveryMs: kernelMs, readbackMs: 0, kernelMs, activeWorkers: 0 };
        },
      };
    },
    close() {},
  };
}

export function makeWorkers(lanes) {
  const workers = Array.from({ length: lanes }, () => new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' }));
  function ask(worker, data) {
    return new Promise((resolve, reject) => {
      worker.onmessage = event => resolve(event.data);
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessageerror = () => reject(new Error('Invalid worker message'));
      worker.postMessage(data);
    });
  }
  return {
    async prepare(curve, count) {
      const params = new Float32Array(new SharedArrayBuffer(count * Float32Array.BYTES_PER_ELEMENT));
      const output = new Float32Array(new SharedArrayBuffer(count * DIMENSIONS * Float32Array.BYTES_PER_ELEMENT));
      const status = new Int32Array(new SharedArrayBuffer((lanes + 1) * Int32Array.BYTES_PER_ELEMENT));
      let generation = 0;
      const shape = { degree: curve.degree, knots: curve.knots, controls: curve.controls };
      const replies = await Promise.all(workers.map((worker, lane) => ask(worker, {
        kind: 'prepare', curve: shape, params, output, status, lane,
      })));
      if (!replies.every(reply => reply.kind === 'ready')) throw new Error('Worker preparation mismatch');
      return {
        async step(input) {
          const start = performance.now();
          params.set(input);
          Atomics.store(status, lanes, ++generation);
          const packed = performance.now();
          const replies = await Promise.all(workers.map((worker, lane) => ask(worker, {
            kind: 'step', generation, lo: Math.floor(lane * count / lanes), hi: Math.floor((lane + 1) * count / lanes),
          })));
          const returned = performance.now();
          if (!replies.every((reply, lane) => reply.kind === 'done' && reply.generation === generation &&
            Atomics.load(status, lane) === generation)) throw new Error('Worker output publication mismatch');
          return {
            output, totalMs: returned - start, uploadMs: packed - start, deliveryMs: returned - packed,
            readbackMs: 0, kernelMs: Math.max(...replies.map(reply => reply.kernelMs)), activeWorkers: workers.length,
          };
        },
      };
    },
    close() { workers.forEach(worker => worker.terminate()); },
  };
}
