import { f64, SharedArray, struct, type Struct } from '@arv/threads';
import { DT, rangeResult, waitForWorkers, type Kernel } from './model.js';
import { heapView } from './arv-layout.mjs';

export const Particle = struct({ x: f64, y: f64, vx: f64, vy: f64 });
export type Particle = Struct<typeof Particle>;

const id = crypto.randomUUID();

export function arvKernel(
  data: SharedArray<Particle>, gateOffset: number, lo: number, hi: number,
  steps: number, kernel: Kernel, workers: number,
) {
  if (workers > 1) waitForWorkers(heapView(gateOffset), workers);
  const started = performance.now();
  if (kernel === 'field') {
    for (let step = 0; step < steps; step++) {
      for (let i = lo; i < hi; i++) {
        const particle = data[i];
        particle.x += particle.vx * DT;
      }
    }
  } else {
    for (let step = 0; step < steps; step++) {
      for (let i = lo; i < hi; i++) {
        const particle = data[i];
        particle.x += particle.vx * DT;
        particle.y += particle.vy * DT;
      }
    }
  }
  return rangeResult(id, lo, hi, started);
}
