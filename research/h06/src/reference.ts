import type { Sample } from './model.js';
import type { Raw } from './raw.mjs';

function base(i: number, seed: number) {
  return ((((Math.imul(i + 1, 0x9e3779b9) ^ seed) >>> 16) & 1023) - 512) / 16;
}

function increment(i: number, seed: number) {
  return (((Math.imul(i + 7, 0x85ebca6b) ^ seed) & 31) + 1) / 16;
}

export function reset(raw: Raw, { count, seed }: Sample) {
  const row = (raw.rows >> 3) + 1;
  const numbers = raw.numbers >> 3;
  for (let i = 0; i <= count; i++) {
    const value = base(i, seed);
    raw.floats[row + i * 3] = value;
    raw.floats[row + i * 3 + 1] = increment(i, seed);
    raw.floats[numbers + i] = value;
  }
}

function verifyNumeric(count: number, passes: number, seed: number) {
  const whole = Math.floor(count / 256) * 32640;
  const tail = count % 256;
  let result = whole * passes;
  for (let pass = 0; pass < passes; pass++) {
    const first = (seed + pass) & 255;
    const run = Math.min(tail, 256 - first);
    const wrap = tail - run;
    result += run * (2 * first + run - 1) / 2 + wrap * (wrap - 1) / 2;
  }
  return result;
}

export function verify(raw: Raw, { workload, count, passes, seed }: Sample, actual: number) {
  let expected = 0;
  const row = (raw.rows >> 3) + 1;
  const link = (raw.links >> 2) + 2;
  const numbers = raw.numbers >> 3;
  const updating = workload === 'walk' || workload === 'typed-call' || workload === 'boxed-call';
  const triangular = passes * (passes + 1) / 2;
  let digest = 0x811c9dc5;
  for (let i = 0; i <= count; i++) {
    const value = base(i, seed);
    const step = increment(i, seed);
    let output = value;
    if (i < count && passes) {
      if (workload === 'write') output = ((i + passes - 1 + seed) & 1023) / 8;
      if (updating) {
        output += step * passes;
        expected += value * passes + step * triangular;
      }
      if (workload === 'read' || workload === 'nested' || workload === 'numbers') expected += value * passes;
    }
    if (raw.floats[row + i * 3] !== output || raw.floats[row + i * 3 + 1] !== step ||
        raw.floats[numbers + i] !== value || raw.integers[link + i * 4] !== raw.rows + i * 24) {
      throw new Error(`Invalid data or sentinel in ${workload} at ${i}`);
    }
    digest = Math.imul(digest ^ (output * 16), 0x01000193);
    digest = Math.imul(digest ^ (step * 16), 0x01000193);
  }
  if (workload === 'numeric') expected = verifyNumeric(count, passes, seed);
  if (actual !== expected) throw new Error(`Invalid ${workload} result: ${actual} instead of ${expected}`);
  digest = Math.imul(digest ^ (actual * 16), 0x01000193);
  return (digest >>> 0).toString(16).padStart(8, '0');
}
