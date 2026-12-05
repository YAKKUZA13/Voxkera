import { splitItems } from './fixture.mjs';

function openWorker() {
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
  let id = 0;
  let pending;
  worker.onmessage = ({ data }) => {
    const call = pending;
    pending = undefined;
    if (!call) throw new Error('Unsolicited spatial worker response');
    if (data.id !== id || data.error) call.reject(new Error(data.error ?? 'Unexpected spatial worker response ID'));
    else call.resolve(data.result);
  };
  worker.onerror = event => {
    pending?.reject(new Error(event.message));
    pending = undefined;
  };
  return {
    call(kind, input) {
      if (pending) throw new Error('Overlapping worker requests');
      return new Promise((resolve, reject) => {
        pending = { resolve, reject };
        worker.postMessage({ kind, input, id: ++id });
      });
    },
    close: () => worker.terminate(),
  };
}

export async function makeShards(lanes) {
  const workers = Array.from({ length: lanes }, openWorker);
  await Promise.all(workers.map(worker => worker.call('ready')));
  return {
    async change(items) {
      const groups = splitItems(items, lanes);
      const replies = await Promise.all(workers.map((worker, lane) => worker.call('change', groups[lane])));
      return { laneMs: replies.map(reply => reply.kernelMs), mergeMs: 0 };
    },
    async query(queries) {
      const replies = await Promise.all(workers.map(worker => worker.call('query', queries)));
      const start = performance.now();
      const rows = queries.map((_, queryIndex) => {
        const merged = new Map();
        for (const reply of replies) {
          for (const item of reply.rows[queryIndex]) {
            if (merged.has(item.id)) throw new Error('ID belongs to two shard owners');
            merged.set(item.id, item);
          }
        }
        return [...merged.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      });
      return { rows, laneMs: replies.map(reply => reply.kernelMs), mergeMs: performance.now() - start };
    },
    close: () => workers.forEach(worker => worker.close()),
  };
}
