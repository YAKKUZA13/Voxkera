import { I32, register, unbox } from '../runtime/threads.js';
import { readRequest, views } from './protocol.js';

export function cellViews(cell) {
  const address = unbox(cell);
  const length = I32[(address >> 2) + 1];
  const element = I32[(address >> 2) + 2];
  if (!address || cell.length !== length || (element & 0xffff) !== 4) throw new Error('Invalid ARV i32 array layout');
  return views(I32.buffer, address + 16, length);
}

export function consumeShared(cell, sequence, words, read, proof) {
  const received = performance.now();
  return readRequest({ sequence, words, read, slot: cellViews(cell), proof }, received);
}

register('src/arv-job.js', { consumeShared });
