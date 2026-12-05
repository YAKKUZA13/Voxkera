import { verifyRead } from './payload.js';

export const stamp = now => performance.timeOrigin + now;

export function views(buffer, offset = 0, length = (buffer.byteLength - offset) / 4) {
  if (!(buffer instanceof SharedArrayBuffer) || offset % 4 !== 0 || length < 18) throw new Error('Invalid shared slot');
  return {
    control: new Int32Array(buffer, offset, 2),
    payload: new Uint32Array(buffer, offset + 8, length - 2),
  };
}

export function publish(slot, sequence) {
  if (Atomics.load(slot.control, 1) !== sequence - 1) throw new Error('Previous shared slot is still in use');
  Atomics.store(slot.control, 0, sequence);
}

export function readRequest({ sequence, words, read, payload, slot, proof }, received) {
  if (slot) {
    if (Atomics.load(slot.control, 0) !== sequence || Atomics.load(slot.control, 1) !== sequence - 1) {
      throw new Error('Invalid shared publication or sequence');
    }
    payload = slot.payload.subarray(0, words);
  }
  const start = performance.now();
  const digest = verifyRead(payload, words, sequence, read);
  const readMs = performance.now() - start;
  if (proof) {
    if (payload instanceof Uint32Array) payload[0] = 0;
    else payload.blocks[0].values[0] = 0;
  }
  if (slot) Atomics.store(slot.control, 1, sequence);
  return { sequence, words, digest, received: stamp(received), readMs, completed: stamp(performance.now()) };
}

export function isDetached(buffer) {
  return buffer instanceof ArrayBuffer && buffer.byteLength === 0 && buffer.detached === true;
}
