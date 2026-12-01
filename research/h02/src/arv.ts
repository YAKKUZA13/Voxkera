import { SharedArray, i32 } from '@arv/threads';
import { run, start, stop } from '@arv/threads/browser';
import { Particle, arvKernel } from './arv-kernel.js';
import { awaitIdle, dataOffset, heapView, payloadAt } from './arv-layout.mjs';
import { dispatchWorkers, FIELD_OFFSETS, STRIDE, type Fixture, type Job } from './model.js';

let count = 0;

export async function open(workers: number) {
  count = workers;
  if (workers) await start({ workers });
}

export function close() {
  if (count) stop();
}

export async function create(size: number): Promise<Fixture> {
  const data = new SharedArray(Particle, size);
  const gate = new SharedArray(i32, 2);
  const gateOffset = dataOffset(gate, 2, 4);
  const gateView = heapView(gateOffset);
  const payloadOffset = dataOffset(data, size, STRIDE * 8);
  const payload = payloadAt(payloadOffset, size * STRIDE);
  data[0].x = 11.25;
  data[0].y = -22.5;
  data[0].vx = 33.75;
  data[0].vy = -44.125;
  data[1].x = 55.25;
  data[size - 1].vy = -66.5;
  if (payload[1] !== 11.25 || payload[2] !== -22.5 || payload[3] !== 33.75 ||
      payload[4] !== -44.125 || payload[STRIDE + 1] !== 55.25 || payload.at(-1) !== -66.5) {
    throw new Error('ARV f64 field offsets do not match the SAB layout');
  }
  return {
    payload,
    layout: { strideBytes: STRIDE * 8, offsets: FIELD_OFFSETS, payloadOffset, bufferBytes: payload.buffer.byteLength },
    dispatch: async (jobs: Job[]) => {
      // The reference keeps the barrier cell live for the fixture's lifetime.
      gate[0] = 0 as i32;
      gate[1] = 0 as i32;
      if (!count) {
        const { lo, hi, steps, kernel, workers } = jobs[0];
        return [arvKernel(data, gateOffset, lo, hi, steps, kernel, workers)];
      }
      return dispatchWorkers(jobs, gateView, ({ lo, hi, steps, kernel, workers }) =>
        run(arvKernel, data, gateOffset, lo, hi, steps, kernel, workers));
    },
  };
}

export async function settle() {
  await awaitIdle(count);
}
