import { WORDS } from './common.mjs';

const LOCK = 0, SEQ = 1, COUNT = 2, HEAD = 3, TAIL = 4, CLOSED = 5;
const HEADER = 8;

export function makeRing(capacity, buffer = new SharedArrayBuffer(HEADER * 4 + capacity * WORDS * 8)) {
  const control = new Int32Array(buffer, 0, HEADER);
  const values = new Float64Array(buffer, HEADER * 4);
  const tryLock = () => Atomics.compareExchange(control, LOCK, 0, 1) === 0;
  function lock() {
    while (!tryLock()) Atomics.wait(control, LOCK, 1);
  }
  function unlock(change) {
    if (change) Atomics.add(control, SEQ, 1);
    Atomics.store(control, LOCK, 0);
    Atomics.notify(control, LOCK, 1);
    if (change) Atomics.notify(control, SEQ);
  }
  function sleep() {
    const seen = Atomics.load(control, SEQ);
    unlock(false);
    Atomics.wait(control, SEQ, seen);
  }
  return {
    buffer,
    depth: () => Atomics.load(control, COUNT),
    async close() {
      while (!tryLock()) await Atomics.waitAsync(control, LOCK, 1).value;
      Atomics.store(control, CLOSED, 1);
      unlock(true);
    },
    send(value) {
      for (;;) {
        lock();
        if (Atomics.load(control, CLOSED)) {
          unlock(false);
          return false;
        }
        if (Atomics.load(control, COUNT) === capacity) {
          sleep();
          continue;
        }
        const tail = Atomics.load(control, TAIL);
        values.set(value, tail * WORDS);
        Atomics.store(control, TAIL, (tail + 1) % capacity);
        Atomics.add(control, COUNT, 1);
        unlock(true);
        return true;
      }
    },
    receive() {
      for (;;) {
        lock();
        if (Atomics.load(control, COUNT)) {
          const head = Atomics.load(control, HEAD);
          const out = values.slice(head * WORDS, (head + 1) * WORDS);
          Atomics.store(control, HEAD, (head + 1) % capacity);
          Atomics.sub(control, COUNT, 1);
          unlock(true);
          return out;
        }
        if (Atomics.load(control, CLOSED)) {
          unlock(false);
          return undefined;
        }
        sleep();
      }
    },
  };
}

const CLOSED_BIT = -2147483648;
const COUNT_MASK = 2147483647;
export function makeCredits(capacity, buffer = new SharedArrayBuffer(4)) {
  const control = new Int32Array(buffer);
  return {
    buffer,
    depth: () => Atomics.load(control, 0) & COUNT_MASK,
    drained: () => Atomics.load(control, 0) === CLOSED_BIT,
    close() {
      Atomics.or(control, 0, CLOSED_BIT);
      Atomics.notify(control, 0);
    },
    admit() {
      for (;;) {
        const old = Atomics.load(control, 0);
        if (old < 0) return false;
        if (old === capacity) Atomics.wait(control, 0, old);
        else if (Atomics.compareExchange(control, 0, old, old + 1) === old) return true;
      }
    },
    consume() {
      Atomics.sub(control, 0, 1);
      Atomics.notify(control, 0, 1);
    },
  };
}
