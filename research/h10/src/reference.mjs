// The recurrence is affine modulo 2^16. Compose its coefficients without calling the worker kernel.
export function reference({ size, seed, lanes, rounds }) {
  const modulus = 65536;
  let position = 1;
  let velocity = 0;
  let bias = 0;
  for (let turn = 0; turn < rounds; turn++) {
    position = position * 109 % modulus;
    velocity = (velocity * 109 + 1) % modulus;
    bias = (bias * 109 + turn) % modulus;
  }
  const target = new Float64Array(size * 6);
  const expected = new Array(lanes).fill(0);
  for (let lane = 0; lane < lanes; lane++) {
    const begin = Math.floor(lane * size / lanes);
    const end = Math.floor((lane + 1) * size / lanes);
    for (let index = begin; index < end; index++) {
      const x = (index * 17 + seed * 31) % modulus;
      const y = (index * 29 + seed * 19) % modulus;
      const vx = (index + seed) % 17 + 1;
      const vy = (index * 3 + seed) % 23 + 1;
      const tx = (position * x + velocity * vx + bias) % modulus;
      const ty = (position * y + velocity * vy + bias) % modulus;
      target.set([x, y, vx, vy, tx, ty], index * 6);
      expected[lane] += tx + ty;
    }
  }
  return { target, expected };
}
