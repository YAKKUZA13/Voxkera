import { atomic, Channel, heapStats, i32, SharedArray } from '@arv/threads';
import { run, start, stop } from '@arv/threads/browser';
import { CANCEL_BIT, ENTERED, PAUSED, PROGRESS, PROGRESS_MASK, RELEASE, WORDS, iterate } from './work.js';

type Words = SharedArray<i32>;

function pause(words: Words) {
  atomic.store(words, PAUSED, 1);
  while (atomic.load(words, RELEASE) === 0) {
    if (atomic.wait(words, RELEASE, 0, 1000) === 'timed-out') throw new Error('ARV gate watchdog');
  }
}

export function walkArv(words: Words, length: number, stride: number, seed: number, gate: number) {
  let done = 0;
  let checks = 0;
  let value = seed;
  atomic.store(words, ENTERED, 1);
  if (gate === 0) pause(words);
  const started = performance.now();
  if (stride === 0) {
    value = iterate(value, length);
    done = length;
  } else {
    while (true) {
      checks++;
      if (atomic.load(words, PROGRESS) < 0 || done === length) break;
      const next = Math.min(length, done + stride);
      const chunk = next - done;
      value = iterate(value, chunk);
      done = next;
      atomic.add(words, PROGRESS, chunk | 0);
      if (done === gate) pause(words);
    }
  }
  return { done, value, checks, kernelMs: performance.now() - started };
}

export async function waiting(channel: Channel<number>, words: Words) {
  atomic.store(words, ENTERED, 1);
  const [value, open] = await channel.recvOkAsync();
  atomic.store(words, PROGRESS, 1);
  return { value: value ?? null, open };
}

export async function openArv() {
  await start({ workers: 1 });
  return {
    create() {
      const words = new SharedArray(i32, WORDS);
      return {
        load: (field: number) => atomic.load(words, field),
        request: () => atomic.or(words, PROGRESS, CANCEL_BIT | 0) & PROGRESS_MASK,
        release: () => {
          atomic.store(words, RELEASE, 1);
          atomic.notify(words, RELEASE);
        },
        run: (length: number, stride: number, seed: number, gate: number) =>
          run(walkArv, words, length, stride, seed, gate),
      };
    },
    close: stop,
    heap: () => {
      const { heapBytes, allocated, freed, pending } = heapStats();
      return { heapBytes, allocated, freed, pending };
    },
  };
}

export function beginChannel() {
  const channel = new Channel<number>(1);
  const words = new SharedArray(i32, WORDS);
  const waitingResult = run(waiting, channel, words);
  return {
    waitingResult,
    entered: () => atomic.load(words, ENTERED),
    progressed: () => atomic.load(words, PROGRESS),
    close: () => channel.close(),
    send: (value: number) => channel.sendAsync(value),
  };
}
