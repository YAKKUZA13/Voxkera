import { heapStats, SharedMap } from '@arv/threads';
import { run, start, stop } from '@arv/threads/browser';

type Item = { readonly id: string; readonly x: number; readonly z: number; readonly radius: number };
type Query = Omit<Item, 'id'>;
type Bucket = SharedMap<string, number>;
type Rows = SharedMap<string, Item>;
type Cells = SharedMap<string, Bucket>;

function cellsFor(query: Query) {
  const { x, z, radius } = query;
  if (![x, z, radius].every(value => Number.isFinite(value) && Math.abs(value) <= 1e9) || radius < 0) {
    throw new RangeError('Spatial coordinates/radius must be finite and bounded');
  }
  const minX = Math.floor((x - radius) / 4);
  const maxX = Math.floor((x + radius) / 4);
  const minZ = Math.floor((z - radius) / 4);
  const maxZ = Math.floor((z + radius) / 4);
  const count = (maxX - minX + 1) * (maxZ - minZ + 1);
  if (!Number.isSafeInteger(count) || count > 4096) throw new RangeError('Spatial operation cell budget exceeded');
  const keys: string[] = [];
  for (let col = minX; col <= maxX; col++) {
    for (let row = minZ; row <= maxZ; row++) keys.push(col + ',' + row);
  }
  return keys;
}

function newBucket(_key: string) {
  return new SharedMap<string, number>();
}

export function changeLane(rows: Rows, cells: Cells, items: Item[]) {
  const started = performance.now();
  // Each ID has one writer, and query batches begin after all writers join.
  // SharedMap synchronizes new buckets and concurrent edits of distinct IDs in a bucket.
  for (const { id, x, z, radius } of items) {
    if (typeof id !== 'string' || id.length === 0 || id.length > 1024) throw new RangeError('Invalid spatial ID');
    const keys = cellsFor({ x, z, radius });
    const previous = rows.get(id);
    if (previous !== undefined) {
      for (const key of cellsFor(previous)) {
        const bucket = cells.get(key);
        if (!bucket?.delete(id)) throw new Error('Missing previous posting');
      }
    }
    rows.set(id, { id, x, z, radius });
    for (const key of keys) {
      const bucket = cells.getOrInsertComputed(key, newBucket);
      bucket.set(id, 1);
    }
  }
  return performance.now() - started;
}

export function queryLane(rows: Rows, cells: Cells, queries: Query[]) {
  const started = performance.now();
  const result: Item[][] = [];
  const hydrated = new Map<string, Item>();
  for (const query of queries) {
    const ids = new Set<string>();
    for (const key of cellsFor(query)) {
      const bucket = cells.get(key);
      if (bucket) for (const id of bucket.keys()) ids.add(id);
    }
    const candidates: Item[] = [];
    for (const id of [...ids].sort()) {
      let item = hydrated.get(id);
      if (!item) {
        const row = rows.get(id);
        if (!row) throw new Error('Missing shared row');
        item = { id, x: row.x, z: row.z, radius: row.radius };
        hydrated.set(id, item);
      }
      candidates.push(item);
    }
    result.push(candidates);
  }
  return { rows: result, kernelMs: performance.now() - started };
}

function owner(id: string, lanes: number) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return (hash >>> 0) % lanes;
}

export async function makeShared(lanes: number) {
  await start({ workers: lanes });
  const rows = new SharedMap<string, Item>();
  const cells = new SharedMap<string, Bucket>();
  return {
    change: async (items: Item[]) => {
      const parts: Item[][] = Array.from({ length: lanes }, () => []);
      for (const item of items) parts[owner(item.id, lanes)].push(item);
      const jobs: Promise<number>[] = [];
      for (const part of parts) jobs.push(run(changeLane, rows, cells, part.map(({ id, x, z, radius }) => ({ id, x, z, radius }))));
      return { laneMs: await Promise.all(jobs), mergeMs: 0 };
    },
    query: async (queries: Query[]) => {
      const jobs: ReturnType<typeof run<[Rows, Cells, Query[]], ReturnType<typeof queryLane>>>[] = [];
      const width = Math.ceil(queries.length / lanes);
      for (let offset = 0; offset < queries.length; offset += width) {
        const part = queries.slice(offset, offset + width).map(({ x, z, radius }) => ({ x, z, radius }));
        jobs.push(run(queryLane, rows, cells, part));
      }
      const replies = await Promise.all(jobs);
      const start = performance.now();
      const result = replies.flatMap(reply => reply.rows);
      return { rows: result, laneMs: replies.map(reply => reply.kernelMs), mergeMs: performance.now() - start };
    },
    stats: heapStats,
    close: stop,
  };
}
