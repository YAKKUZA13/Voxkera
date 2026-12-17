export const stats = {};

export function createPool(budget, counters) {
  const free = new Map();
  const active = [];
  let retained = 0;
  let busy = false;

  function begin() {
    if (busy) throw Error('Overlapping mesh scopes');
    busy = true;
  }

  function acquire(Type, length, site) {
    if (!busy) throw Error('Missing mesh scope');
    const bytes = length * Type.BYTES_PER_ELEMENT;
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(64, bytes)));
    let buffer = free.get(capacity)?.pop();
    if (buffer) {

      if (buffer.byteLength !== capacity) {
        retained -= capacity;
        counters.detached++;
        buffer = undefined;
      }
    }
    if (buffer) counters.hits++;
    else {
      counters.misses++;
      if (retained + capacity > budget) {
        counters.fallback++;
        counters[site] += bytes;
        return new Type(length);
      }
      buffer = new ArrayBuffer(capacity);
      retained += capacity;
      counters[site] += capacity;
    }
    active.push({ capacity, buffer });
    // Fresh view resets logical length. IDs are fully overwritten, empty grid cells must be zero.
    const view = new Type(buffer, 0, length);
    if (site === 'grid') view.fill(0);
    return view;
  }

  function release() {
    if (!busy) throw Error('Duplicate release');
    for (const { capacity, buffer } of active) {
      if (buffer.byteLength !== capacity) {
        retained -= capacity;
        if (!buffer.byteLength) counters.detached++;
      } else {
        if (!free.has(capacity)) free.set(capacity, []);
        free.get(capacity).push(buffer);
      }
    }
    active.length = 0;
    busy = false;
    counters.retained = retained;
  }
  return { begin, acquire, release };
}

const pool = createPool(512 * 1024, stats);
export const { begin, release } = pool;
export function reset() {
  Object.assign(stats, { ids: 0, grid: 0, scratch: 0, hits: 0, misses: 0, fallback: 0, detached: 0, retained: 0 });
}
export function allocate(Type, length, site) {
  if (POOLED) return pool.acquire(Type, length, site);
  stats[site] += length * Type.BYTES_PER_ELEMENT;
  return new Type(length);
}
