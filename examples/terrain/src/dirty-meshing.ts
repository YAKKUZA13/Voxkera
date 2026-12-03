import type { MeshVersion } from './world.js';

type VersionedResult = { trace: { chunk: number; dependencies: MeshVersion } };

export function createDirtyMeshing<Result extends VersionedResult, Published>(
  schedule: (flush: () => void) => void,
  build: (ids: readonly number[], signal: AbortSignal) => Promise<Result[]>,
  isCurrent: (id: number, version: MeshVersion) => boolean,
  publish: (results: Result[]) => Published[],
) {
  const pending = new Set<number>();
  const controller = new AbortController();
  const waiters: { resolve: (value: Published[]) => void; reject: (error: unknown) => void }[] = [];
  let published: Published[] = [];
  let scheduled = false, running = false, closed = false, batches = 0, discarded = 0, coalesced = 0;

  function requestFlush() {
    if (scheduled || running || closed || !pending.size) return;
    scheduled = true;
    schedule(() => { void flush(); });
  }

  async function flush() {
    scheduled = false;
    if (closed) return;
    running = true;
    const ids = [...pending].sort((a, b) => a - b);
    pending.clear();
    batches++;
    try {
      const results = await build(ids, controller.signal);
      if (closed) return;
      if (results.some(({ trace }) => !isCurrent(trace.chunk, trace.dependencies))) {
        // Publish the seam together. A stale input supersedes this entire batch.
        discarded += results.length;
        for (const id of ids) pending.add(id);
      } else {
        published = published.concat(publish(results));
      }
    } catch (error) {
      if (closed) return;
      for (const id of ids) pending.add(id);
      published = [];
      for (const waiter of waiters.splice(0)) waiter.reject(error);
      return;
    } finally {
      running = false;
    }
    if (pending.size) requestFlush();
    else {
      const settled = published;
      published = [];
      for (const waiter of waiters.splice(0)) waiter.resolve(settled);
    }
  }

  return {
    status() { return { batches, discarded, coalesced, pending: pending.size, running }; },
    enqueue(ids: readonly number[]) {
      if (closed) return Promise.reject(new DOMException('Terrain build was superseded', 'AbortError'));
      for (const id of ids) {
        if (pending.has(id)) coalesced++;
        pending.add(id);
      }
      if (!pending.size && !running) return Promise.resolve([]);
      const promise = new Promise<Published[]>((resolve, reject) => waiters.push({ resolve, reject }));
      requestFlush();
      return promise;
    },
    close() {
      closed = true;
      controller.abort();
      pending.clear();
      published = [];
      for (const waiter of waiters.splice(0)) waiter.reject(new DOMException('Terrain build was superseded', 'AbortError'));
    },
  };
}
