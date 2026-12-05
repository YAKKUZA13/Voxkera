import { run, start, stop } from '@arv/threads/browser';
import { atomic, Channel, Lock, SharedMap, type Struct } from '@arv/threads';
import { evaluate } from './generated.js';
import { increment, leaf, lockPair, mapOps, pending, produce, publish, readAndClear, Slot, State, tree } from './work.js';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function settle<T>(promise: Promise<T>) {
  return promise.then(
    value => ({ status: 'fulfilled', value }),
    error => ({ status: 'rejected', error: String(error), cause: String(error.cause ?? '') }),
  );
}
async function until(state: Struct<typeof State>, expected: number) {
  while (atomic.load(state, 'ready') < expected) await delay(1);
}

async function counter(lanes: number, steps: number) {
  const atomicState = new State();
  const first: Promise<void>[] = [];
  for (let lane = 0; lane < lanes; lane++) first.push(run(increment, atomicState, steps, lanes, true));
  await Promise.all(first);
  const control = new State();
  const second: Promise<void>[] = [];
  for (let lane = 0; lane < lanes; lane++) second.push(run(increment, control, steps, lanes, false));
  await Promise.all(second);
  return { actual: atomicState.count, control: control.count };
}

async function map(operations: [string, number, number][][], order: number[]) {
  const entries = new SharedMap<number, number>();
  const state = new State();
  const history = await Promise.all(order.map(
    lane => run(mapOps, entries, state, operations.length, lane, JSON.stringify(operations[lane])),
  ));
  return { history: history.flat(), entries: [...entries] };
}

async function channels(counts: number[], strides: number[], order: number[], capacity: number, slow: number) {
  const channel = new Channel<number>(capacity);
  const received: number[] = [];
  const drain = (async () => {
    for await (const value of channel) {
      received.push(value);
      if (received.length % slow === 0) await delay(1);
    }
  })();
  try {
    await Promise.all(order.map(lane => run(produce, channel, lane, counts[lane], strides[lane])));
  } finally {
    channel.close();
    await drain;
  }
  return received;
}

async function channelClose(capacity: number) {
  const full = new Channel<number | undefined>(capacity);
  await full.sendAsync(void 0);
  for (let index = 1; index < capacity; index++) await full.sendAsync(index);
  let senderSettled = false;
  const sender = settle(full.sendAsync(123)).then(result => {
    senderSettled = true;
    return result;
  });
  const empty = new Channel<undefined>(0);
  const receiver = empty.recvOkAsync();
  await delay(8);
  const blocked = !senderSettled;
  full.close();
  empty.close();
  const drained = [];
  for (let index = 0; index <= capacity; index++) drained.push(await full.recvOkAsync());
  return { blocked, send: await sender, drained, receive: await receiver };
}

async function scopes() {
  const result = [];
  for (const mode of [0, 1, 2]) {
    const state = new State();
    const outcome = await settle(run(tree, state, mode));
    result.push({ outcome, completed: state.count, branches: state.progress });
  }
  return result;
}

let deadlock: Promise<void[]>;
async function beginDeadlock() {
  const a = new Lock();
  const b = new Lock();
  const state = new State();
  deadlock = Promise.all([run(lockPair, a, b, state), run(lockPair, b, a, state)]);
  deadlock.catch(() => {});
  await until(state, 2);
  return state.count;
}

async function termination(workers: number) {
  const queuedState = new State();
  const queued = settle(run(leaf, queuedState, false));
  stop();
  const queuedOutcome = await queued;
  await start({ workers, check: true });

  const state = new State();
  const channel = new Channel<number>(1);
  const active = settle(run(pending, channel, state));
  await until(state, 1);
  stop();
  const activeOutcome = await active;
  await start({ workers, check: true });
  const cleanState = new State();
  const result = await run(leaf, cleanState, false);
  return { queuedOutcome, queuedProgress: queuedState.count, activeOutcome, staleProgress: state.progress, result };
}

async function lifetime(values: [number, boolean][]) {
  const slot = new Slot();
  const result = [];
  for (const [value, fail] of values) {
    const writer = await settle(run(publish, slot, value, fail));
    const read = await run(readAndClear, slot);
    result.push({ writer, read, cleared: slot.entry === null });
  }
  return result;
}

Object.assign(globalThis, {
  h08: {
    open(workers: number) {
      if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('Expected cross-origin isolation');
      return start({ workers, check: true });
    },
    counter, map, channels, channelClose, scopes, termination, lifetime, beginDeadlock,
    waitDeadlock: () => deadlock,
    differential: (cases: [number, number, number][]) => cases.map(([program, input, salt]) => evaluate[program](input, salt)),
    close: stop,
  },
});
