// One implementation is used by the page and both worker runtimes.
export function checksum(lo, hi, items, grain, skewed, seed) {
  const light = grain >>> 2;
  const heavy = 2 * grain - light;
  let sum = 0;
  for (let item = lo; item < hi; item++) {
    let value = seed ^ Math.imul(item + 1, 0x9e3779b9);
    const iterations = !skewed ? grain : item < items / 2 ? heavy : light;
    for (let step = 0; step < iterations; step++) {
      value ^= value << 13;
      value ^= value >>> 17;
      value ^= value << 5;
    }
    sum = (sum + value) | 0;
  }
  return sum;
}

const executorId = crypto.randomUUID();

export function workerResult(lo, hi, items, grain, skewed, seed) {
  const start = performance.now();
  const digest = checksum(lo, hi, items, grain, skewed, seed);
  const end = performance.now();
  return { lo, hi, digest, executorId, start: performance.timeOrigin + start, duration: end - start };
}
