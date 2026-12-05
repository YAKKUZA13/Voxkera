export const DT = 1 / 64;
export const STRIDE = 5; // one 8-byte header slot, then four f64 values
export const FIELD_OFFSETS = [8, 16, 24, 32];
export const SEED = 42;
export const BARRIER_TIMEOUT_MS = 15_000;

export type Kernel = 'field' | 'particles';
export type Sample = { size: number; steps: number; kernel: Kernel };
export type Job = { lo: number; hi: number; steps: number; kernel: Kernel; workers: number };
export type Range = {
  id: string;
  lo: number;
  hi: number;
  started: number;
  durationMs: number;
};
export type Fixture = {
  payload: Float64Array;
  layout: { strideBytes: number; offsets: number[]; payloadOffset: number; bufferBytes: number };
  dispatch(jobs: Job[]): Promise<Range[]>;
};

export function rangeResult(id: string, lo: number, hi: number, started: number): Range {
  return {
    id, lo, hi,
    started: performance.timeOrigin + started,
    durationMs: performance.now() - started,
  };
}

export function waitForWorkers(counter: Int32Array<SharedArrayBuffer>, workers: number) {
  if (workers < 2) return;
  const arrived = Atomics.add(counter, 0, 1) + 1;
  Atomics.notify(counter, 0);
  if (arrived === workers) {
    Atomics.store(counter, 1, 1);
    Atomics.notify(counter, 1);
  } else if (Atomics.wait(counter, 1, 0, BARRIER_TIMEOUT_MS) === 'timed-out') {
    throw new Error('Worker barrier timed out');
  }
}

// Acknowledge one queued job before sending the next. All workers remain at
// the same barrier until the final job arrives. This avoids ARV pool growth
// driven by a burst of queued jobs during its idle-to-running transition.
export async function dispatchWorkers(
  jobs: Job[], gate: Int32Array<SharedArrayBuffer>, run: (job: Job, i: number) => Promise<Range>,
) {
  const pending: Promise<Range>[] = [];
  for (const [i, job] of jobs.entries()) {
    const result = run(job, i);
    pending.push(result);
    if (i + 1 === jobs.length) break;
    await Promise.race([
      waitForArrival(gate, i + 1),
      result.then(() => { throw new Error('Worker exited before the barrier opened'); }),
    ]);
  }
  return Promise.all(pending);
}

async function waitForArrival(gate: Int32Array<SharedArrayBuffer>, count: number) {
  let arrived = Atomics.load(gate, 0);
  while (arrived < count) {
    const wait = Atomics.waitAsync(gate, 0, arrived, BARRIER_TIMEOUT_MS);
    if (await wait.value === 'timed-out') throw new Error('Worker arrival timed out');
    arrived = Atomics.load(gate, 0);
  }
}
