import { atomic, Channel, i32, struct } from '@arv/threads';
import { now, observer, packet, spin } from './common.mjs';

export const State = struct({ ready: i32, go: i32, probe: i32 });
type State = { ready: i32; go: i32; probe: i32 } & InstanceType<typeof State>;

function enter(state: State) {
  atomic.add(state, 'ready', 1);
  while (atomic.load(state, 'go') === 0) atomic.wait(state, 'go', 0);
}

export function produce(channel: Channel<number[]>, stateHandle: unknown, lane: number, count: number,
                        burstEvery: number, burstGapMs: number, probe: boolean) {
  const waits: number[] = [];
  let sent = 0;
  const state = stateHandle as State;
  enter(state);
  for (; sent < count; sent++) {
    if (burstEvery && sent && sent % burstEvery === 0) spin(burstGapMs);
    if (probe) atomic.store(state, 'probe', (sent + 1) | 0);
    const start = now();
    try {
      channel.send(packet(lane, sent, start));
    } catch (error) {
      if (error instanceof TypeError && error.message === 'own: send on a closed channel') break;
      throw error;
    }
    if (sent % 8 === 0) waits.push(now() - start);
  }
  return { sent, closed: sent !== count, waits, finishedAt: now() };
}

export function consume(channel: Channel<number[]>, stateHandle: unknown, lanes: number, workMs: number,
                        depthIndex: number, probe: boolean) {
  const heap = (globalThis as typeof globalThis & { __escapeSab: SharedArrayBuffer }).__escapeSab;
  const words = new Int32Array(heap);
  const sample = observer(lanes, workMs);
  const state = stateHandle as State;
  enter(state);
  if (probe) atomic.store(state, 'probe', 1);
  for (const value of channel) sample.next(value, Atomics.load(words, depthIndex));
  return sample.report();
}
