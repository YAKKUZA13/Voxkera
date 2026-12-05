import { dt, dvx, dvy, seed, tiles } from './kernel.js';

export function permutation(count) {
  const indices = new Uint32Array(new SharedArrayBuffer(count * Uint32Array.BYTES_PER_ELEMENT));
  let state = seed;
  for (let i = 0; i < count; i++) indices[i] = i;
  const width = count / tiles;
  for (let lo = 0; lo < count; lo += width) {
    // Keep ownership ranges identical for 1, 2, 4 and 8 workers.
    for (let i = lo + width - 1; i > lo; i--) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const j = lo + (state >>> 0) % (i - lo + 1);
      const value = indices[i];
      indices[i] = indices[j];
      indices[j] = value;
    }
  }
  return indices.buffer;
}

function reference(index) {
  return Math.imul(index + seed, 0x9e3779b9);
}

export function initialize({ stride, x, y, vx, vy }, count) {
  for (let i = 0; i < count; i++) {
    const value = reference(i);
    const index = i * stride;
    x[index] = (value & 0x3ff) / 16;
    y[index] = ((value >>> 10) & 0x3ff) / 16;
    vx[index] = (64 + ((value >>> 20) & 0xff)) / 256;
    vy[index] = (96 + ((value >>> 12) & 0xff)) / 256;
  }
}

export function verify({ stride, x, y, vx, vy }, count, { operation, steps }) {
  const full = operation === 'full';
  const one = operation === 'field';
  const updates = steps * dt;
  const acceleration = full ? steps * (steps - 1) / 2 * dt : 0;
  let digest = 0x811c9dc5;
  for (let i = 0; i < count; i++) {
    const value = reference(i);
    const px = (value & 0x3ff) / 16;
    const py = ((value >>> 10) & 0x3ff) / 16;
    const sx = (64 + ((value >>> 20) & 0xff)) / 256;
    const sy = (96 + ((value >>> 12) & 0xff)) / 256;
    const index = i * stride;
    if (x[index] !== px + (one ? updates : sx * updates + dvx * acceleration) ||
        y[index] !== py + (one ? 0 : sy * updates + dvy * acceleration) ||
        vx[index] !== sx + (full ? dvx * steps : 0) ||
        vy[index] !== sy + (full ? dvy * steps : 0)) throw new Error(`Invalid particle ${i} in ${operation}`);
    digest = Math.imul(digest ^ (x[index] * 16384), 0x01000193);
    digest = Math.imul(digest ^ (y[index] * 16384), 0x01000193);
    digest = Math.imul(digest ^ (vx[index] * 256), 0x01000193);
    digest = Math.imul(digest ^ (vy[index] * 256), 0x01000193);
  }
  return (digest >>> 0).toString(16).padStart(8, '0');
}
