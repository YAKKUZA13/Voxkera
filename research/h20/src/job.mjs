import { register, SharedArray } from '../runtime/own.js';

export function analyze(batch) {
  let sum = 0;
  for (const string of batch) {
    if (string.length !== 80 || !string.startsWith('h20:') || string.at(-1) !== 'u') {
      throw new Error('Unexpected wire payload');
    }
    sum += Number(string.slice(4, 14));
  }
  return { entries: batch.length, sum };
}

let slot;
export function writeOneSlot(start, count) {
  slot ??= new SharedArray(String, 1);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const string = `h20:${(start + i).toString().padStart(10, '0')}${'u'.repeat(66)}`;
    slot[0] = string;
    if (slot[0] !== string) throw new Error('Shared string changed');
    slot[0] = '';
    sum += start + i;
  }
  return { entries: count, sum };
}

register('src/h20-job.mjs', { analyze, writeOneSlot });
