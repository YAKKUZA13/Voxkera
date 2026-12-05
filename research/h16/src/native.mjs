import { CANCEL_BIT, ENTERED, PROGRESS, PROGRESS_MASK, RELEASE, WORDS } from './work.js';

export async function openNative() {
  const worker = new Worker(new URL('./native-worker.mjs', import.meta.url), { type: 'module' });
  const pending = new Map();
  let next = 0;
  let closed = false;

  function fail(error) {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }

  worker.onmessage = ({ data }) => {
    const reply = pending.get(data.id);
    if (!reply) return;
    pending.delete(data.id);
    if (data.error) reply.reject(new Error(data.error));
    else reply.resolve(data.value);
  };
  worker.onerror = event => fail(new Error(event.message));
  worker.onmessageerror = () => fail(new Error('Invalid worker message'));

  function ask(kind, args = [], transfer = []) {
    if (closed) return Promise.reject(new Error('Native pool stopped'));
    const id = ++next;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, kind, args }, transfer);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  function close() {
    if (closed) return;
    closed = true;
    worker.terminate();
    fail(new Error('Native pool stopped'));
  }

  try {
    await ask('ping');
  } catch (error) {
    close();
    throw error;
  }
  return {
    create() {
      const words = new Int32Array(new SharedArrayBuffer(WORDS * Int32Array.BYTES_PER_ELEMENT));
      return {
        load: field => Atomics.load(words, field),
        request: () => Atomics.or(words, PROGRESS, CANCEL_BIT) & PROGRESS_MASK,
        release: () => {
          Atomics.store(words, RELEASE, 1);
          Atomics.notify(words, RELEASE);
        },
        run: (length, stride, seed, gate) => ask('walk', [words, length, stride, seed, gate]),
      };
    },
    beginChannel() {
      const { port1, port2 } = new MessageChannel();
      const state = new Int32Array(new SharedArrayBuffer(WORDS * Int32Array.BYTES_PER_ELEMENT));
      const waitingResult = ask('channel', [port2, state], [port2]).finally(() => port1.close());
      return {
        waitingResult,
        entered: () => Atomics.load(state, ENTERED),
        progressed: () => Atomics.load(state, PROGRESS),
        // The application sends a closure sentinel because MessagePort.close has no receive result.
        close: () => port1.postMessage({ kind: 'close' }),
        send: value => port1.postMessage({ kind: 'value', value }),
      };
    },
    close,
    heap: () => ({ pending: pending.size }),
  };
}
