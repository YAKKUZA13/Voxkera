import { isDetached, readRequest, views } from './protocol.js';

let mode;
let slot;

globalThis.onmessage = event => {
  const data = event.data;
  const received = performance.now();
  try {
    if (data.kind === 'open') {
      mode = data.mode;
      slot = data.shared ? views(data.shared) : null;
      postMessage({ kind: 'ready' });
      return;
    }
    const result = readRequest({ ...data, slot }, received);
    if (mode === 'D') {
      const buffer = data.payload.buffer;
      postMessage({ kind: 'ack', result, payload: data.payload }, [buffer]);
      postMessage({ kind: 'detached', sequence: data.sequence, detached: isDetached(buffer) });
    } else {
      postMessage({ kind: 'ack', result });
    }
  } catch (error) {
    postMessage({ kind: 'error', message: String(error) });
  }
};
