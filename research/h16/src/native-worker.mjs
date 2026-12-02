import { ENTERED, PAUSED, PROGRESS, RELEASE, iterate } from './work.js';

function pause(words) {
  Atomics.store(words, PAUSED, 1);
  while (Atomics.load(words, RELEASE) === 0) {
    if (Atomics.wait(words, RELEASE, 0, 1000) === 'timed-out') throw new Error('Native gate watchdog');
  }
}

function walk(words, length, stride, seed, gate) {
  let done = 0;
  let checks = 0;
  let value = seed;
  Atomics.store(words, ENTERED, 1);
  if (gate === 0) pause(words);
  const started = performance.now();
  if (stride === 0) {
    value = iterate(value, length);
    done = length;
  } else {
    while (true) {
      checks++;
      if (Atomics.load(words, PROGRESS) < 0 || done === length) break;
      const next = Math.min(length, done + stride);
      const chunk = next - done;
      value = iterate(value, chunk);
      done = next;
      Atomics.add(words, PROGRESS, chunk);
      if (done === gate) pause(words);
    }
  }
  return { done, value, checks, kernelMs: performance.now() - started };
}

self.onmessage = ({ data: { id, kind, args } }) => {
  const ok = value => self.postMessage({ id, value });
  try {
    if (kind === 'ping') return ok(true);
    if (kind === 'walk') return ok(walk(...args));
    if (kind !== 'channel') throw new Error('Unknown worker operation');
    const [port, state] = args;
    port.onmessage = ({ data }) => {
      Atomics.store(state, PROGRESS, 1);
      ok({ value: data.value ?? null, open: data.kind === 'value' });
      port.close();
    };
    Atomics.store(state, ENTERED, 1);
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
