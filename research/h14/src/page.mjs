import { GO, PROBE, READY, now } from './common.mjs';
import { makeCredits, makeRing } from './ring.mjs';

let pool;
let openedMode;
let workers = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(test, label) {
  const deadline = now() + 5000;
  while (!test()) {
    if (now() > deadline) throw new Error('Barrier timeout: ' + label);
    await sleep(0);
  }
}

function waitOrFailure(test, label, tasks) {
  const failed = new Promise((_, reject) => {
    for (const task of tasks) task.catch(reject);
  });
  return Promise.race([waitFor(test, label), failed]);
}

function call(worker, message, ports = []) {
  const pending = new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.error !== undefined) reject(new Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = event => reject(new Error(event.message));
    worker.postMessage(message, ports);
  });
  // The coordinator may still be waiting for every participant at the start barrier.
  pending.catch(() => {});
  return pending;
}

function nativePool(mode, lanes) {
  const count = mode === 'counter' ? lanes : lanes + 1;
  const ready = Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' });
    workers.push(worker);
    worker.onmessage = ({ data }) => data.ready ? resolve() : reject(new Error('Worker initialization failed'));
    worker.onerror = event => reject(new Error(event.message));
  }));
  function makeCase(capacity) {
    const transport = mode === 'sab' ? makeRing(capacity) : makeCredits(capacity);
    const state = new SharedArrayBuffer(12);
    const control = new Int32Array(state);
    const channels = mode === 'transfer' ? Array.from({ length: lanes }, () => new MessageChannel()) : [];
    const config = { mode, state, buffer: transport.buffer, capacity, lanes };
    return {
      produce(lane, params, probe) {
        const ports = mode === 'transfer' ? [channels[lane].port1] : [];
        return call(workers[lane], { ...config, ...params, role: 'produce', lane, probe, ports }, ports);
      },
      consume(workMs, probe) {
        const ports = channels.map(channel => channel.port2);
        return call(workers[lanes], { ...config, role: 'consume', workMs, probe, ports }, ports);
      },
      ready: () => Atomics.load(control, READY),
      go: () => {
        Atomics.store(control, GO, 1);
        Atomics.notify(control, GO);
      },
      probe: () => Atomics.load(control, PROBE),
      depth: transport.depth,
      async close() {
        await transport.close();
        if (mode === 'transfer') workers[lanes].postMessage({ role: 'close' });
      },
    };
  }
  return Promise.all(ready).then(() => ({ makeCase, close: () => workers.forEach(worker => worker.terminate()) }));
}

async function arvPool(lanes) {
  await import('../runtime/heap.js');
  const { atomic, Channel } = await import('../runtime/threads.js');
  const { start, run, stop } = await import('../runtime/browser.js');
  const { State, produce, consume } = await import('./arv.js');
  await start({ workers: lanes + 1 });
  return {
    close: stop,
    makeCase(capacity) {
      const state = new State();
      const channel = new Channel(capacity);
      // Read-only diagnostics against the pinned 0.2.0 channel layout.
      const heap = new Int32Array(globalThis.__escapeSab);
      const base = channel.$cell >> 2;
      if (heap[base] !== 24 || heap[base + 1] !== capacity || heap[base + 6] !== 0 || heap[base + 10] !== 0) {
        throw new Error('Unexpected ARV Channel header');
      }
      const depthIndex = base + 6;
      return {
        produce(lane, params, probe) {
          const result = run(produce, channel, state, lane, params.count, params.burstEvery, params.burstGapMs, probe);
          result.catch(() => {});
          return result;
        },
        consume(workMs, probe) {
          const result = run(consume, channel, state, lanes, workMs, depthIndex, probe);
          result.catch(() => {});
          return result;
        },
        ready: () => atomic.load(state, 'ready'),
        go: () => {
          atomic.store(state, 'go', 1);
          atomic.notify(state, 'go');
        },
        probe: () => atomic.load(state, 'probe'),
        depth: () => Atomics.load(heap, depthIndex),
        close: () => channel.close(),
      };
    },
  };
}

async function open(mode, lanes) {
  if (!crossOriginIsolated) throw new Error('H14 requires cross-origin isolation');
  openedMode = mode;
  const started = now();
  pool = mode === 'arv' ? await arvPool(lanes) : await nativePool(mode, lanes);
  return now() - started;
}

async function flow({ lanes, capacity, count, burstEvery, burstGapMs, workMs }) {
  const queue = pool.makeCase(capacity);
  const consumer = queue.consume(workMs, false);
  const offers = Array.from({ length: lanes }, (_, lane) => queue.produce(lane, { count, burstEvery, burstGapMs }, false));
  await waitOrFailure(() => queue.ready() === lanes + 1, 'flow ready', [...offers, consumer]);
  const startedAt = now();
  queue.go();
  const producers = await Promise.all(offers);
  const closingAt = now();
  await queue.close();
  const received = await consumer;
  const closedAt = now();
  if (queue.depth() !== 0 || received.counts.some(value => value !== count) || producers.some(value => value.sent !== count)) {
    throw new Error('Queue did not drain all producer messages');
  }
  return { startedAt, closingAt, closedAt, producers, received };
}

async function gates() {
  const capacity = 4;
  const full = pool.makeCase(capacity);
  let producerSettled = false;
  const producer = full.produce(0, { count: capacity + 1, burstEvery: 0, burstGapMs: 0 }, true)
    .then(value => {
      producerSettled = true;
      return value;
    });
  await waitOrFailure(() => full.ready() === 1, 'blocking sender ready', [producer]);
  full.go();
  await waitOrFailure(() => full.probe() === capacity + 1 && full.depth() === capacity, 'full queue', [producer]);
  await sleep(12);
  if (producerSettled || full.depth() !== capacity) throw new Error('Capacity did not block the final send');
  const fullBeforeClose = full.depth();
  await full.close();
  const { sent, closed } = await producer;
  const drained = await full.consume(0, false);
  if (sent !== capacity || !closed || drained.counts[0] !== capacity || full.depth() !== 0) {
    throw new Error('Closing a full queue did not release sender and retain admitted messages');
  }

  const empty = pool.makeCase(capacity);
  let receiverSettled = false;
  const receiver = empty.consume(0, true).then(value => {
    receiverSettled = true;
    return value;
  });
  await waitOrFailure(() => empty.ready() === 1, 'blocking receiver ready', [receiver]);
  empty.go();
  await waitOrFailure(() => empty.probe() === 1, 'empty receiver entered', [receiver]);
  await sleep(12);
  if (receiverSettled || empty.depth() !== 0) throw new Error('Empty queue did not block receiver');
  await empty.close();
  const ending = await receiver;
  if (ending.counts[0] !== 0 || !ending.drained) throw new Error('Closing empty queue did not release receiver');
  return { fullBeforeClose, sent, rejected: capacity + 1 - sent, drained: drained.counts, receiverAfterClose: ending.counts[0] };
}

async function counter({ mode, lanes, amount }) {
  if (openedMode !== 'counter') throw new Error('Open counter workers first');
  const state = new SharedArrayBuffer(12);
  const barrier = new Int32Array(state);
  const buffer = new SharedArrayBuffer(lanes * 128);
  const pending = workers.slice(0, lanes).map((worker, lane) => call(worker, { role: 'counter', mode, lane, amount, buffer, state }));
  await waitFor(() => Atomics.load(barrier, READY) === lanes, 'counter');
  const start = now();
  Atomics.store(barrier, GO, 1);
  Atomics.notify(barrier, GO);
  const values = await Promise.all(pending);
  const words = new Int32Array(buffer);
  const reduceStart = now();
  const result = mode === 'local' ? values.reduce((sum, row) => sum + row.local, 0) :
    mode === 'shared' ? Atomics.load(words, 0) :
      values.reduce((sum, _, lane) => sum + Atomics.load(words, lane * 32), 0);
  const done = now();
  const expected = values.reduce((sum, _, lane) => sum + amount + Math.floor((amount + (lane & 1)) / 2), 0);
  if (result !== expected) throw new Error('Counter reduction differs from exact total');
  return { wallMs: done - start, kernelMs: Math.max(...values.map(row => row.done - row.started)),
    reduceMs: done - reduceStart, result, expected };
}

Object.assign(globalThis, { h14: { open, flow, gates, counter, close: () => pool.close() } });
