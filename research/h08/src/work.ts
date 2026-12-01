import { atomic, Channel, f64, i32, Lock, ref, scope, SharedMap, struct, type Struct } from '@arv/threads';

export const State = struct({ count: i32, ready: i32, progress: i32 });
type State = Struct<typeof State>;

function barrier(state: State, lanes: number) {
  atomic.add(state, 'ready', 1);
  atomic.notify(state, 'ready');
  for (let ready = atomic.load(state, 'ready'); ready < lanes; ready = atomic.load(state, 'ready')) {
    atomic.wait(state, 'ready', ready);
  }
}

export function increment(state: State, steps: number, lanes: number, atomically: boolean) {
  barrier(state, lanes);
  if (atomically) {
    for (let step = 0; step < steps; step++) atomic.add(state, 'count', 1);
  } else {
    for (let step = 0; step < steps; step++) state.count++;
  }
}

export function mapOps(map: SharedMap<number, number>, state: State, lanes: number, lane: number, encoded: string) {
  const operations: [string, number, number][] = JSON.parse(encoded);
  barrier(state, lanes);
  return operations.map(([op, key, value], index) => {
    const start = atomic.add(state, 'count', 1);
    let result: number | boolean | null = null;
    switch (op) {
      case 'set': map.set(key, value); break;
      case 'get': result = map.get(key) ?? null; break;
      case 'delete': result = map.delete(key); break;
      case 'insert': result = map.getOrInsert(key, value); break;
      default: throw new Error(`Unknown operation ${op}`);
    }
    return { lane, index, op, key, value, start, end: atomic.add(state, 'count', 1), result };
  });
}

export async function produce(channel: Channel<number>, lane: number, count: number, stride: number) {
  for (let index = 0; index < count; index++) {
    if (index % stride === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    await channel.sendAsync(lane * 1000 + index);
  }
}

export function leaf(state: State, fail: boolean) {
  atomic.add(state, 'count', 1);
  if (fail) throw new Error('h08-child-error');
  return 7;
}

function branch(state: State, fail: boolean) {
  scope(children => {
    children.spawn(leaf, state, fail);
    children.spawn(leaf, state, false);
  });
  atomic.add(state, 'progress', 1);
}

export function tree(state: State, mode: number) {
  return scope(children => {
    children.spawn(branch, state, mode === 1);
    children.spawn(leaf, state, false);
    if (mode === 2) throw new Error('h08-body-error');
    return 17;
  });
}

export function lockPair(first: Lock, second: Lock, state: State) {
  using outer = first.hold();
  barrier(state, 2);
  using inner = second.hold();
  atomic.add(state, 'count', 1);
}

export async function pending(channel: Channel<number>, state: State) {
  atomic.store(state, 'ready', 1);
  const value = await channel.recvAsync();
  atomic.add(state, 'progress', 1);
  return value;
}

interface Entry {
  value: number;
  child: Entry | null;
}

const Entry = struct<Entry>({ value: f64, child: ref<Entry>() });
export const Slot = struct({ entry: ref<Entry>() });
type Slot = Struct<typeof Slot>;

export function publish(slot: Slot, value: number, fail: boolean) {
  const root = new Entry();
  const child = new Entry();
  root.value = value;
  child.value = value * 2;
  root.child = child;
  slot.entry = root;
  if (fail) throw new Error('h08-ownership-error');
}

export function readAndClear(slot: Slot) {
  const root = slot.entry;
  if (!root || !root.child) throw new Error('Lost a live root or child');
  const alias = root.child;
  slot.entry = null;
  root.child = null;
  return root.value + alias.value;
}
