import { seedRow, type Fixture } from './work.js';
import type { Request, Reply } from './sab-worker.js';

function ask(worker: Worker, request: Request) {
  return new Promise<Reply>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Reply>) => resolve(data);
    worker.onerror = event => reject(new Error(event.message));
    worker.onmessageerror = () => reject(new Error('Invalid worker message'));
    worker.postMessage(request);
  });
}

export async function open(lanes: number, padded: boolean) {
  const workers = Array.from({ length: lanes }, () =>
    new Worker(new URL('./sab-worker.js', import.meta.url), { type: 'module' }));
  const close = () => workers.forEach(worker => worker.terminate());
  try {
    const replies = await Promise.all(workers.map(worker => ask(worker, { kind: 'open' })));
    if (!replies.every(reply => reply.kind === 'open')) throw new Error('Pool did not open');
  } catch (error) {
    close();
    throw error;
  }

  return {
    async create(size: number, seed: number): Promise<Fixture> {
      const offset = padded ? 1 : 0;
      const stride = 6 + offset;
      const buffer = new SharedArrayBuffer(size * stride * Float64Array.BYTES_PER_ELEMENT);
      const data = new Float64Array(buffer);
      const status = new SharedArrayBuffer(lanes * Int32Array.BYTES_PER_ELEMENT);
      const ready = new Int32Array(status);
      for (let i = 0; i < size; i++) data.set(seedRow(i, seed), i * stride + offset);
      const replies = await Promise.all(workers.map((worker, lane) => ask(worker, { kind: 'attach', buffer, status, lane, stride, offset })));
      if (!replies.every(reply => reply.kind === 'attach')) throw new Error('Pool did not attach the buffer');
      let version = 0;
      return {
        async step(jobs) {
          version++;
          const results = await Promise.all(jobs.map((job, lane) => ask(workers[lane], { kind: 'step', job, version })));
          return results.map((result, lane) => {
            if (result.kind !== 'step' || result.version !== version || Atomics.load(ready, lane) !== version) {
              throw new Error('Unexpected worker reply or incomplete publication');
            }
            return result;
          });
        },
        snapshot() {
          const result = new Float64Array(size * 6);
          for (let i = 0; i < size; i++) {
            const index = i * stride + offset;
            result.set(data.subarray(index, index + 6), i * 6);
          }
          return result;
        },
      };
    },
    close,
  };
}
