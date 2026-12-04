import type { MeshVersion } from './world.js';
import { SupersededMesh } from './meshing-window.js';

type VersionedResult = { trace: { chunk: number; dependencies: MeshVersion } };

export function createDirtyMeshing<Result extends VersionedResult, Published>(
  schedule: (flush: () => void) => void,
  build: (ids: readonly number[], signal: AbortSignal, edits: ReadonlySet<number>) => Promise<Result[]>,
  isCurrent: (id: number, version: MeshVersion) => boolean,
  publish: (results: Result[], signal: AbortSignal, current: () => boolean) => Published[] | Promise<Published[]>,
) {
  const pending = new Set<number>();
  const pendingEdits = new Set<number>();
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
    const edits = new Set(pendingEdits);
    pending.clear();
    pendingEdits.clear();
    batches++;
    try {
      const results = await build(ids, controller.signal, edits);
      if (closed) return;
      const current = () => results.every(({ trace }) => isCurrent(trace.chunk, trace.dependencies));
      if (!current()) throw new SupersededMesh();
      const submitted = publish(results, controller.signal, current);
      const committed = Array.isArray(submitted) ? submitted : await submitted;
      if (!closed) published = published.concat(committed);
    } catch (error) {
      if (closed) return;
      for (const id of ids) pending.add(id);
      for (const id of edits) pendingEdits.add(id);
      if (error instanceof SupersededMesh) discarded += ids.length;
      else {
        published = [];
        for (const waiter of waiters.splice(0)) waiter.reject(error);
        return;
      }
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
    enqueue(ids: readonly number[], edit = false) {
      if (closed) return Promise.reject(new DOMException('Terrain build was superseded', 'AbortError'));
      for (const id of ids) {
        if (pending.has(id)) coalesced++;
        pending.add(id);
        if (edit) pendingEdits.add(id);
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
      pendingEdits.clear();
      published = [];
      for (const waiter of waiters.splice(0)) waiter.reject(new DOMException('Terrain build was superseded', 'AbortError'));
    },
  };
}
