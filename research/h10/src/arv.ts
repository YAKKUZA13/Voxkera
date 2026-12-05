import { f64, SharedArray, struct, type Struct } from '@arv/threads';
import { run, start, stop } from '@arv/threads/browser';
import { seedRow, transform, type Fixture, type Job } from './work.js';

const Record = struct({ x: f64, y: f64, vx: f64, vy: f64, tx: f64, ty: f64 });
type Record = Struct<typeof Record>;
const worker = crypto.randomUUID();

export function processLane(data: SharedArray<Record>, lo: number, hi: number, rounds: number) {
  const started = performance.now();
  let sum = 0;
  for (let i = lo; i < hi; i++) {
    const row = data[i];
    const x = transform(row.x, row.vx, rounds);
    const y = transform(row.y, row.vy, rounds);
    row.tx = x;
    row.ty = y;
    sum += x + y;
  }
  return { sum, kernelMs: performance.now() - started, worker };
}

export async function open(lanes: number) {
  await start({ workers: lanes });
  return { create, close: stop };
}

function create(size: number, seed: number): Fixture {
  const data = new SharedArray(Record, size);
  for (let i = 0; i < size; i++) {
    const [x, y, vx, vy] = seedRow(i, seed);
    const row = data[i];
    row.x = x;
    row.y = y;
    row.vx = vx;
    row.vy = vy;
  }
  return {
    step: (jobs: Job[]) => Promise.all(jobs.map(({ lo, hi, rounds }) =>
      run(processLane, data, lo, hi, rounds))),
    snapshot: () => {
      const result = new Float64Array(size * 6);
      for (let i = 0; i < size; i++) {
        const row = data[i];
        result.set([row.x, row.y, row.vx, row.vy, row.tx, row.ty], i * 6);
      }
      return result;
    },
  };
}
