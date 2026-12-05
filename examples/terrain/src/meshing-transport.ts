export type MeshTransport = 'clone' | 'transfer' | 'sab';

export type SharedPacket = { memory: SharedArrayBuffer; bytes: number };

const HEADER_BYTES = Int32Array.BYTES_PER_ELEMENT;
export const MAX_REUSABLE_SHARED_BYTES = 8 * 1024 * 1024;

export const transportNow = () => performance.timeOrigin + performance.now();

export function writeSharedPacket(value: Uint8Array, id: number, reusable?: SharedArrayBuffer): SharedPacket {
  const bytes = value.byteLength;
  const size = HEADER_BYTES + bytes;
  const memory = reusable && reusable.byteLength >= size ? reusable : new SharedArrayBuffer(size);
  new Uint8Array(memory, HEADER_BYTES, bytes).set(value);
  // The slot cannot be reused until the receiver finishes its private snapshot.
  Atomics.store(new Int32Array(memory, 0, 1), 0, id);
  return { memory, bytes };
}

export function readSharedPacket({ memory, bytes }: SharedPacket, id: number, limit: number): ArrayBuffer {
  if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > limit || HEADER_BYTES + bytes > memory.byteLength ||
    Atomics.load(new Int32Array(memory, 0, 1), 0) !== (id | 0)) throw new Error('Invalid shared terrain packet');
  return new Uint8Array(memory, HEADER_BYTES, bytes).slice().buffer;
}
