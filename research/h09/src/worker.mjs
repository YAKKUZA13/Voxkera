import { CELLS, fillLane } from './kernel.js';

let data;
let stamps;
let lane;

self.onmessage = ({ data: message }) => {
  if (message.buffer) {
    lane = message.lane;
    data = new Float64Array(message.buffer, 0, 2 * CELLS);
    stamps = new Int32Array(message.buffer, data.byteLength);
    self.postMessage({ ready: true });
    return;
  }
  const { slot, version, iterations } = message;
  const hash = fillLane(data.subarray(slot * CELLS, (slot + 1) * CELLS), lane, version, iterations);
  Atomics.store(stamps, 2 * slot + lane, version);
  self.postMessage({ version, hash });
};
