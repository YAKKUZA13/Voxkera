import { numericLoop, type Sample } from './model.js';
import type { Raw } from './raw.mjs';

function applyRaw(floats: Float64Array, position: number) {
  floats[position] += floats[position + 1];
  return floats[position];
}

export function manual(raw: Raw, { workload, count, passes, seed }: Sample) {
  if (workload === 'numeric') return numericLoop(count, passes, seed);
  const { floats, integers } = raw;
  const row = (raw.rows >> 3) + 1;
  const link = (raw.links >> 2) + 2;
  const numbers = raw.numbers >> 3;
  let result = 0;
  switch (workload) {
    case 'read':
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < count; i++) result += floats[row + i * 3];
      }
      break;
    case 'write':
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < count; i++) floats[row + i * 3] = ((i + pass + seed) & 1023) / 8;
      }
      break;
    case 'walk':
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < count; i++) {
          const position = row + i * 3;
          floats[position] += floats[position + 1];
          result += floats[position];
        }
      }
      break;
    case 'nested':
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < count; i++) result += floats[(integers[link + i * 4] >> 3) + 1];
      }
      break;
    case 'typed-call':
    case 'boxed-call':
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < count; i++) result += applyRaw(floats, row + i * 3);
      }
      break;
    case 'numbers':
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < count; i++) result += floats[numbers + i];
      }
      break;
  }
  return result;
}
