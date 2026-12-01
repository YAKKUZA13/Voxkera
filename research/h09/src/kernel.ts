export const WIDTH = 64;
export const HEIGHT = 32;
export const CELLS = WIDTH * HEIGHT;
export const STRIDE = CELLS / 2;
export const HASH_START = 2166136261;

export function valueAt(index: number, version: number, iterations: number) {
  let x = Math.imul(index + 1, 0x9e3779b9) ^ Math.imul(version + 1, 0x85ebca6b);
  for (let step = 0; step < iterations; step++) {
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d) + step | 0;
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b);
  }
  return (x ^ (x >>> 16)) >>> 0;
}

export function hashCell(hash: number, value: number) {
  return Math.imul(hash ^ value, 16777619) >>> 0;
}

export function fillLane(buffer: Float64Array, lane: number, version: number, iterations: number) {
  let hash = HASH_START;
  const end = (lane + 1) * STRIDE;
  for (let index = lane * STRIDE; index < end; index++) {
    const value = valueAt(index, version, iterations);
    buffer[index] = value;
    hash = hashCell(hash, value);
  }
  return hash;
}
