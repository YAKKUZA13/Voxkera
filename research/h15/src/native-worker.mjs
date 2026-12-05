// The same acyclic records, sentinels, and per-lane history as research/h07/src/work.ts.
const SIZES = [32, 512, 8192];
const RINGS = [8, 48];
const history = RINGS.map(size => new Array(size));
let lane;
function sizeFor(round, index) {
  return SIZES[(round + index) % SIZES.length];
}
function idFor(round, index) {
  return round * 4096 + lane * 2048 + index + 1;
}
function marker(id) {
  return id & 1 ? `позиция-${id}-${'я'.repeat(48)}` : `entry-${id}`;
}
function item(id, words) {
  const body = new Float64Array(words);
  body[0] = id;
  body[words >> 1] = id + 0.125;
  body[words - 1] = -id;
  return { id, note: marker(id), body, next: null };
}
function assertItem(entry, id, words) {
  if (!entry || entry.id !== id || entry.note !== marker(id) || entry.body.length !== words ||
      entry.body[0] !== id || entry.body[words >> 1] !== id + 0.125 || entry.body[words - 1] !== -id) {
    throw new Error(`Invalid native entry ${id}`);
  }
}
function assertChain(entry, id, words) {
  assertItem(entry, id, words);
  assertItem(entry.next, -id, 32);
  if (entry.next.next !== null) throw new Error('Native child gained a reference');
}
const commands = {
  open(workerLane) { lane = workerLane; },
  pulse(round, count) {
    const start = performance.now();
    let entries = 0;
    let payloadBytes = 0;
    for (let index = 0; index < count; index++) {
      const id = idFor(round, index);
      const words = sizeFor(round, index);
      const entry = item(id, words);
      entries++;
      payloadBytes += 8 * words;
      if (index < 2 || (index & 15) === 0) {
        entry.next = item(-id, 32);
        entries++;
        payloadBytes += 256;
        assertChain(entry, id, words);
      } else {
        assertItem(entry, id, words);
      }
      if (index < 2) {
        const ring = history[index];
        const position = (round - 1) % ring.length;
        const previous = round - ring.length;
        if (previous > 0) assertChain(ring[position], idFor(previous, index), sizeFor(previous, index));
        else if (ring[position]) throw new Error('Unexpected root in initial native ring');
        ring[position] = entry;
      }
    }
    return { entries, payloadBytes, kernelMs: performance.now() - start };
  },
  snapshot(round) {
    let checked = 0;
    for (let index = 0; index < RINGS.length; index++) {
      const ring = history[index];
      for (let back = 0; back < Math.min(round, ring.length); back++) {
        const epoch = round - back;
        assertChain(ring[(epoch - 1) % ring.length], idFor(epoch, index), sizeFor(epoch, index));
        checked++;
      }
    }
    return checked;
  },
  cleanup() { history.forEach(ring => ring.fill(null)); },
};
self.onmessage = ({ data: { method, args } }) => {
  try {
    self.postMessage({ value: commands[method](...args) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
