import { DT, STRIDE, rangeResult, waitForWorkers, type Job } from './model.js';

const id = crypto.randomUUID();

export function sabKernel(data: Float64Array, gate: Int32Array<SharedArrayBuffer>, job: Job) {
  const { lo, hi, steps, kernel, workers } = job;
  waitForWorkers(gate, workers);
  const started = performance.now();
  if (kernel === 'field') {
    for (let step = 0; step < steps; step++) {
      for (let i = lo; i < hi; i++) {
        const base = i * STRIDE + 1;
        data[base] += data[base + 2] * DT;
      }
    }
  } else {
    for (let step = 0; step < steps; step++) {
      for (let i = lo; i < hi; i++) {
        const base = i * STRIDE + 1;
        data[base] += data[base + 2] * DT;
        data[base + 1] += data[base + 3] * DT;
      }
    }
  }
  return rangeResult(id, lo, hi, started);
}
