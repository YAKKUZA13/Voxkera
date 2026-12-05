import { sabKernel } from './sab-kernel.js';
import type { Job } from './model.js';

let payload: Float64Array;
let gate: Int32Array<SharedArrayBuffer>;

globalThis.onmessage = ({ data }: MessageEvent<{ payload: Float64Array; gate: typeof gate } | Job>) => {
  if ('payload' in data) {
    ({ payload, gate } = data);
    postMessage({ ready: true });
    return;
  }
  try {
    postMessage({ range: sabKernel(payload, gate, data) });
  } catch (error) {
    postMessage({ error: String(error) });
  }
};

postMessage({ ready: true });
