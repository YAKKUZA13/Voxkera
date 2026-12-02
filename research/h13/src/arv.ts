import { SharedArray } from '@arv/threads';
import { run, start, stop } from '@arv/threads/browser';

const DIMENSIONS = 3;
const scratch = new Float64Array(6 * DIMENSIONS);
const worker = crypto.randomUUID();

export function splineRange(knots: SharedArray<number>, controls: SharedArray<number>, params: SharedArray<number>,
                            output: SharedArray<number>, degree: number, lo: number, hi: number) {
  const start = performance.now();
  const last = controls.length / DIMENSIONS - 1;
  for (let i = lo; i < hi; i++) {
    const u = params[i];
    let span = degree;
    while (span < last && u >= knots[span + 1]) span++;
    for (let j = 0; j <= degree; j++) {
      const base = (span - degree + j) * DIMENSIONS;
      for (let axis = 0; axis < DIMENSIONS; axis++) scratch[j * DIMENSIONS + axis] = controls[base + axis];
    }
    for (let order = 1; order <= degree; order++) {
      for (let j = degree; j >= order; j--) {
        const left = knots[span - degree + j];
        const distance = Math.fround(knots[span + 1 + j - order] - left);
        const alpha = distance === 0 ? 0 : Math.fround(Math.fround(u - left) / distance);
        const inverse = Math.fround(1 - alpha);
        for (let axis = 0; axis < DIMENSIONS; axis++) {
          const index = j * DIMENSIONS + axis;
          scratch[index] = Math.fround(Math.fround(inverse * scratch[index - DIMENSIONS]) + Math.fround(alpha * scratch[index]));
        }
      }
    }
    for (let axis = 0; axis < DIMENSIONS; axis++) output[i * DIMENSIONS + axis] = scratch[degree * DIMENSIONS + axis];
  }
  return { kernelMs: performance.now() - start, worker };
}

export async function makeArv(lanes: number) {
  await start({ workers: lanes });
  return {
    prepare: (curve: { knots: Float32Array; controls: Float32Array; degree: number }, count: number) => {
      const knots = new SharedArray(Number, curve.knots.length);
      const controls = new SharedArray(Number, curve.controls.length);
      const params = new SharedArray(Number, count);
      const output = new SharedArray(Number, count * DIMENSIONS);
      const result = new Float32Array(count * DIMENSIONS);
      for (let i = 0; i < knots.length; i++) knots[i] = curve.knots[i];
      for (let i = 0; i < controls.length; i++) controls[i] = curve.controls[i];
      return {
        step: async (input: Float32Array) => {
          const start = performance.now();
          for (let i = 0; i < count; i++) params[i] = input[i];
          const packed = performance.now();
          const jobs = [];
          for (let lane = 0; lane < lanes; lane++) {
            const lo = Math.floor(lane * count / lanes);
            const hi = Math.floor((lane + 1) * count / lanes);
            jobs.push(run(splineRange, knots, controls, params, output, curve.degree, lo, hi));
          }
          const samples = await Promise.all(jobs);
          const returned = performance.now();
          for (let i = 0; i < result.length; i++) result[i] = output[i];
          const end = performance.now();
          return {
            output: result, totalMs: end - start, uploadMs: packed - start, deliveryMs: returned - packed,
            readbackMs: end - returned, kernelMs: Math.max(...samples.map(item => item.kernelMs)),
            activeWorkers: new Set(samples.map(item => item.worker)).size,
          };
        },
      };
    },
    close: stop,
  };
}
