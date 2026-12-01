function step(value) {
  const low = (value ^ (value * 8192)) >>> 0;
  const high = (low ^ (low >>> 17)) >>> 0;
  return (high ^ (high * 32)) >>> 0;
}

function apply(basis, value) {
  let result = 0;
  while (value) {
    const bit = value & -value;
    result ^= basis[31 - Math.clz32(bit)];
    value ^= bit;
  }
  return result >>> 0;
}

// Xorshift is linear over GF(2). Each basis is a squared transition, so the
// reference jumps ahead by a binary decomposition of the iteration count.
const powers = [Uint32Array.from({ length: 32 }, (_, bit) => step(2 ** bit))];
for (let exponent = 1; exponent < 32; exponent++) {
  const previous = powers[exponent - 1];
  powers.push(previous.map(value => apply(previous, value)));
}

function jump(iterations, value) {
  for (let exponent = 0; iterations > 0; exponent++, iterations >>>= 1) {
    if (iterations & 1) value = apply(powers[exponent], value);
  }
  return value;
}

export function reference(lo, hi, items, grain, skewed, seed) {
  const light = Math.floor(grain / 4);
  let result = 0;
  for (let item = lo; item < hi; item++) {
    const cost = !skewed ? grain : item * 2 < items ? grain * 2 - light : light;
    result = (result + jump(cost, seed ^ Math.imul(item + 1, 0x9e3779b9))) | 0;
  }
  return result;
}
