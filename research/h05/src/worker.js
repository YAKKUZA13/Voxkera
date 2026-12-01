import { increment, makeLayouts, updateLayout } from './kernel.js';

const executor = crypto.randomUUID();
let gate;
let fixture;

function barrier(workers) {
  if (Atomics.add(gate, 0, 1) === workers - 1) {
    Atomics.store(gate, 1, 1);
    Atomics.notify(gate, 1);
  } else if (Atomics.wait(gate, 1, 0, 15000) === 'timed-out') {
    throw new Error('Barrier timed out');
  }
}

globalThis.onmessage = ({ data }) => {
  try {
    if (data.kind === 'open') {
      gate = new Int32Array(data.gate);
      postMessage({ ready: true });
      return;
    }
    if (data.kind === 'attach') {
      const { buffer, indices, count } = data;
      fixture = indices
        ? { layouts: makeLayouts(buffer, count), order: new Uint32Array(indices) }
        : { integers: new Int32Array(buffer) };
      postMessage({ ready: true });
      return;
    }
    const { job, sample, workers } = data;
    const layouts = fixture.layouts;
    const layout = layouts?.[sample.layout];
    const order = sample.order === 'random' ? fixture.order : null;
    barrier(workers);
    const start = performance.now();
    if (layouts) updateLayout(layout, order, job);
    else increment(fixture.integers, job);
    const durationMs = performance.now() - start;
    Atomics.add(gate, 2, 1);
    const { lo, hi, stride } = job;
    postMessage({ executor, lo, hi, stride, start: performance.timeOrigin + start, durationMs });
  } catch (error) {
    postMessage({ error: String(error) });
  }
};

postMessage({ ready: true });
