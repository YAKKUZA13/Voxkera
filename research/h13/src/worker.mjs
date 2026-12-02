import { makeEvaluator } from './kernel.js';

let curve;
let params;
let output;
let status;
let lane;
const evaluate = makeEvaluator(Math.fround);

self.onmessage = ({ data }) => {
  if (data.kind === 'prepare') {
    ({ curve, params, output, status, lane } = data);
    self.postMessage({ kind: 'ready' });
    return;
  }
  const { lo, hi, generation } = data;
  if (Atomics.load(status, status.length - 1) !== generation) throw new Error('Input publication mismatch');
  const start = performance.now();
  evaluate(curve.knots, curve.controls, params, output, curve.degree, lo, hi);
  const kernelMs = performance.now() - start;
  Atomics.store(status, lane, generation);
  self.postMessage({ kind: 'done', generation, kernelMs });
};
