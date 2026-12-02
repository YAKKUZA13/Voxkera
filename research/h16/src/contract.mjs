export const MODES = ['native', 'arv'];
export const GATES = ['before-submit', 'queued', 'running', 'before-publish', 'generation', 'channel', 'hard-stop', 'close'];
export const STRIDES = [0, 64, 1024, 16384];
export const BENCH_LENGTH = 1048576;
export const CANCEL_LENGTH = 16777216;
export const SEED = 91;

// Compute the nth power of an affine map over Z/(2^32), independently of the worker loop.
export function expected(count, seed) {
  let multiplier = 1664525;
  let constant = 1013904223;
  let value = seed;
  for (let remaining = count; remaining; remaining >>>= 1) {
    if (remaining & 1) value = Math.imul(value, multiplier) + constant | 0;
    constant = Math.imul(constant, multiplier) + constant | 0;
    multiplier = Math.imul(multiplier, multiplier);
  }
  return value;
}
