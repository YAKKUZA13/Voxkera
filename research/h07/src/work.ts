import { collectCycles, f64, ref, SharedArray, str, struct, type Struct } from '@arv/threads';
import { drain, probe } from './heap-probe.mjs';

interface Entry {
  id: number;
  note: string;
  body: SharedArray<number> | null;
  next: Entry | null;
}

const Entry = struct<Entry>({ id: f64, note: str, body: ref<SharedArray<number>>(), next: ref<Entry>() });
export const Slot = struct({ entry: ref<Entry>() });
type Slot = Struct<typeof Slot>;
const Large = struct({ buffer: ref<SharedArray<number>>() });

export const SHORT = 8;
export const LONG = 48;
export const LANES = 2;
const WIDTH = SHORT + LONG;
export const ROOT = LANES * WIDTH;
const SIZES = [32, 512, 8192];

function sizeFor(round: number, index: number) {
  return SIZES[(round + index) % SIZES.length];
}

function marker(id: number) {
  return id & 1 ? `позиция-${id}-${'я'.repeat(48)}` : `entry-${id}`;
}

function itemId(round: number, lane: number, index: number) {
  return round * 4096 + lane * 2048 + index + 1;
}

function item(id: number, words: number): Entry {
  const entry = new Entry();
  const body = new SharedArray(Number, words);
  entry.id = id;
  entry.note = marker(id);
  body[0] = id;
  body[words >> 1] = id + 0.125;
  body[words - 1] = -id;
  entry.body = body;
  return entry;
}

function assertItem(entry: Entry, id: number, words: number) {
  const body = entry.body;
  if (!body || entry.id !== id || entry.note !== marker(id) || body.length !== words ||
      body[0] !== id || body[words >> 1] !== id + 0.125 || body[words - 1] !== -id) {
    throw new Error(`Invalid retained entry ${id}`);
  }
}

function assertChain(entry: Entry, id: number, words: number) {
  assertItem(entry, id, words);
  const child = entry.next;
  if (!child) throw new Error(`Missing child of ${id}`);
  assertItem(child, -id, 32);
  if (child.next !== null) throw new Error('An acyclic child gained an edge');
}

function makeCycle(base: number, count: number): Entry {
  const root = item(base, 8);
  if (count === 1) {
    root.next = root;
    return root;
  }
  const second = item(base + 1, 8);
  root.next = second;
  if (count === 2) {
    second.next = root;
  } else {
    const third = item(base + 2, 8);
    second.next = third;
    third.next = root;
  }
  return root;
}

function assertCycle(root: Entry, id: number, count: number) {
  let node = root;
  for (let i = 0; i < count; i++) {
    assertItem(node, id + i, 8);
    const next = node.next;
    if (!next) throw new Error('Cycle lost an edge');
    node = next;
  }
  if (node !== root) throw new Error('Cycle closed at the wrong node');
}

export function keepRootCycle(slots: SharedArray<Slot>) {
  slots[ROOT].entry = makeCycle(-100, 3);
}

function historySlot(lane: number, index: number, round: number) {
  return lane * WIDTH + (index === 0 ? (round - 1) % SHORT : SHORT + (round - 1) % LONG);
}

export function churn(slots: SharedArray<Slot>, lane: number, round: number, count: number, cyclic: boolean) {
  const started = performance.now();
  let entries = 0;
  let payloadBytes = 0;
  for (let i = 0; i < count; i++) {
    const id = itemId(round, lane, i);
    const words = sizeFor(round, i);
    const entry = item(id, words);
    entries++;
    payloadBytes += 8 * words;
    if (i < 2 || (i & 15) === 0) {
      entry.next = item(-id, 32);
      entries++;
      payloadBytes += 256;
      assertChain(entry, id, words);
    } else {
      assertItem(entry, id, words);
    }
    if (i < 2) {
      const position = historySlot(lane, i, round);
      const previousRound = round - (i === 0 ? SHORT : LONG);
      const previous = slots[position].entry;
      if (previousRound > 0) {
        if (!previous) throw new Error('A retained slot was freed early');
        assertChain(previous, itemId(previousRound, lane, i), sizeFor(previousRound, i));
      } else if (previous) {
        throw new Error('Uninitialized slot contained an entry');
      }
      slots[position].entry = entry;
    }
  }
  if (cyclic) {
    const base = itemId(round, lane, 1024);
    for (let length = 1; length <= 3; length++) {
      const cycle = makeCycle(base + length * 4, length);
      assertCycle(cycle, base + length * 4, length);
      entries += length;
      payloadBytes += length * 64;
    }
  }
  return { entries, payloadBytes, kernelMs: performance.now() - started };
}

export function verifyHistory(slots: SharedArray<Slot>, round: number, cyclic: boolean) {
  let checked = 0;
  for (let lane = 0; lane < LANES; lane++) {
    for (let index = 0; index < 2; index++) {
      const history = index === 0 ? SHORT : LONG;
      for (let back = 0; back < Math.min(round, history); back++) {
        const epoch = round - back;
        const entry = slots[historySlot(lane, index, epoch)].entry;
        if (!entry) throw new Error(`History lost lane ${lane}, epoch ${epoch}`);
        assertChain(entry, itemId(epoch, lane, index), sizeFor(epoch, index));
        checked++;
      }
    }
  }
  const root = slots[ROOT].entry;
  if (cyclic) {
    if (!root) throw new Error('Missing externally reachable cycle');
    assertCycle(root, -100, 3);
  } else if (root) {
    throw new Error('Acyclic scenario unexpectedly contains a root cycle');
  }
  return checked;
}

export function clear(slots: SharedArray<Slot>) {
  for (let i = 0; i < slots.length; i++) slots[i].entry = null;
}

export function lifetimeGate(fail: boolean) {
  const entry = item(2468, 512);
  const alias = entry;
  entry.next = item(-2468, 32);
  assertChain(alias, 2468, 512);
  if (fail) throw new Error('H07 expected exception');
  return alias.id;
}

export function cycleGate(slots: SharedArray<Slot>) {
  const rooted = slots[ROOT].entry;
  if (!rooted) throw new Error('Gate needed a live cycle');
  assertCycle(rooted, -100, 3);
  for (let count = 1; count <= 3; count++) {
    const lost = makeCycle(9900 + count * 4, count);
    assertCycle(lost, 9900 + count * 4, count);
  }
}

export function exhaustionGate() {
  const blocks = new SharedArray(Large, 10);
  const words = 4 * 1024 * 1024;
  let count = 0;
  let failure = '';
  try {
    for (; count < blocks.length; count++) {
      const buffer = new SharedArray(Number, words);
      buffer[0] = count + 1;
      buffer[words - 1] = -(count + 1);
      blocks[count].buffer = buffer;
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    failure = error.message;
  }
  if (!failure || count < 2 || count >= blocks.length) throw new Error('Expected bounded shared heap exhaustion');
  for (let i = 0; i < count; i++) {
    const buffer = blocks[i].buffer;
    if (!buffer || buffer[0] !== i + 1 || buffer[words - 1] !== -(i + 1)) throw new Error('Lost buffer on exhaustion');
  }
  const atLimit = probe();
  blocks[count - 1].buffer = null;
  drain();
  const replacement = new SharedArray(Number, words);
  replacement[words - 1] = 1234;
  if (replacement[words - 1] !== 1234 || blocks[0].buffer![0] !== 1) throw new Error('Heap failed to recover');
  return { count, blockBytes: words * 8, failure, atLimit, recovered: true };
}

export function sweep() {
  const start = performance.now();
  const blocks = collectCycles();
  return { blocks, durationMs: performance.now() - start };
}
