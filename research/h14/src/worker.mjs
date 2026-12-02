import { GO, PROBE, READY, now, observer, packet, spin } from './common.mjs';
import { makeCredits, makeRing } from './ring.mjs';

function enter(barrier) {
  Atomics.add(barrier, READY, 1);
  while (Atomics.load(barrier, GO) === 0) Atomics.wait(barrier, GO, 0);
}

function produce(data) {
  const { mode, state, buffer, lane, capacity, count, burstGapMs, burstEvery, probe, ports } = data;
  const barrier = new Int32Array(state);
  const transport = mode === 'sab' ? makeRing(capacity, buffer) : makeCredits(capacity, buffer);
  const waits = [];
  let sent = 0;
  enter(barrier);
  for (; sent < count; sent++) {
    if (burstEvery && sent && sent % burstEvery === 0) spin(burstGapMs);
    if (probe) Atomics.store(barrier, PROBE, sent + 1);
    const start = now();
    const value = packet(lane, sent, start);
    if (mode === 'sab') {
      if (!transport.send(value)) break;
    } else {
      if (!transport.admit()) break;
      const data = Float64Array.from(value);
      ports[0].postMessage(data.buffer, [data.buffer]);
      if (data.byteLength !== 0) throw new Error('Transfer buffer stayed attached');
    }
    if (sent % 8 === 0) waits.push(now() - start);
  }
  return { sent, closed: sent !== count, waits, finishedAt: now() };
}

let onClose;
async function consume(data) {
  const { mode, state, buffer, capacity, lanes, workMs, ports, probe } = data;
  const barrier = new Int32Array(state);
  const transport = mode === 'sab' ? makeRing(capacity, buffer) : makeCredits(capacity, buffer);
  const sample = observer(lanes, workMs);
  enter(barrier);
  if (probe) Atomics.store(barrier, PROBE, 1);
  if (mode === 'sab') {
    for (let value; (value = transport.receive()) !== undefined;) sample.next(value, transport.depth());
    return sample.report();
  }
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!transport.drained()) return;
      for (const port of ports) port.close();
      resolve(sample.report());
    };
    onClose = check;
    for (const port of ports) {
      port.onmessage = ({ data: bytes }) => {
        try {
          transport.consume();
          sample.next(new Float64Array(bytes), transport.depth());
          check();
        } catch (error) {
          reject(error);
        }
      };
    }
    check();
  });
}

function counter(data) {
  const { mode, lane, state, buffer, amount } = data;
  const barrier = new Int32Array(state);
  const words = new Int32Array(buffer);
  const slot = mode === 'shared' ? 0 : lane * 32;
  let local = 0;
  enter(barrier);
  const started = now();
  if (mode === 'local') {
    for (let i = 0; i < amount; i++) local += 1 + ((i + lane) & 1);
  } else {
    for (let i = 0; i < amount; i++) Atomics.add(words, slot, 1 + ((i + lane) & 1));
  }
  const done = now();
  return { local, started, done };
}

self.onmessage = async ({ data }) => {
  try {
    if (data.role === 'close') {
      onClose?.();
      return;
    }
    const result = data.role === 'produce' ? produce(data) : data.role === 'consume' ?
      await consume(data) : counter(data);
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: String(error.stack ?? error) });
  }
};
self.postMessage({ ready: true });
