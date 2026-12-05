import { dispatchWorkers, FIELD_OFFSETS, STRIDE, type Fixture, type Job, type Range } from './model.js';
import { sabKernel } from './sab-kernel.js';

const pool: Worker[] = [];

type Reply = { ready: true } | { error: string } | { range: Range };

function receive(worker: Worker, message?: unknown): Promise<Reply> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Reply>) => resolve(data);
    worker.onerror = event => reject(new Error(event.message || 'SAB worker failed'));
    worker.onmessageerror = () => reject(new Error('Invalid SAB worker reply'));
    if (message !== undefined) worker.postMessage(message);
  });
}

export async function open(workers: number) {
  await Promise.all(Array.from({ length: workers }, async () => {
    const worker = new Worker(new URL('./sab-worker.js', import.meta.url), { type: 'module', name: 'sab' });
    pool.push(worker);
    if (!('ready' in await receive(worker))) throw new Error('Missing SAB worker readiness');
  }));
}

export function close() {
  for (const worker of pool.splice(0)) worker.terminate();
}

export async function create(size: number): Promise<Fixture> {
  const payload = new Float64Array(new SharedArrayBuffer(size * STRIDE * Float64Array.BYTES_PER_ELEMENT));
  const gate = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
  await Promise.all(pool.map(async worker => {
    if (!('ready' in await receive(worker, { payload, gate }))) throw new Error('Missing SAB fixture acknowledgement');
  }));
  return {
    payload,
    layout: { strideBytes: STRIDE * 8, offsets: FIELD_OFFSETS, payloadOffset: 0, bufferBytes: payload.buffer.byteLength },
    async dispatch(jobs: Job[]) {
      gate.fill(0);
      if (!pool.length) return [sabKernel(payload, gate, jobs[0])];
      return dispatchWorkers(jobs, gate, async (job, i) => {
        const reply = await receive(pool[i], job);
        if ('range' in reply) return reply.range;
        throw new Error('error' in reply ? reply.error : 'Missing SAB result');
      });
    },
  };
}

export async function settle() {}
