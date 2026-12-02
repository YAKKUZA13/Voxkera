export const DIMENSIONS = 3;
export const TOLERANCES = {
  f32: { absolute: 2e-6, relative: 3e-6 },
  f64: { absolute: 2e-13, relative: 3e-13 },
};
export const PROFILES = [
  { id: 'cubic', degree: 3, interior: [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875], seed: 2017 },
  { id: 'quintic-repeated', degree: 5, interior: [0.125, 0.25, 0.5, 0.5, 0.5, 0.5, 0.5, 0.75, 0.875], seed: 7193 },
];

function random(seed) {
  let bits = seed | 0;
  return () => {
    bits ^= bits << 13;
    bits ^= bits >>> 17;
    bits ^= bits << 5;
    return (bits >>> 0) / 0x100000000;
  };
}

function boundarySamples(knots) {
  const single = new Float32Array(1);
  const bits = new Uint32Array(single.buffer);
  const params = [];
  for (const knot of new Set(knots)) {
    single[0] = knot;
    const word = bits[0];
    if (knot > 0) {
      bits[0] = word - 1;
      params.push(single[0]);
    }
    params.push(knot);
    if (knot < 1) {
      bits[0] = word + 1;
      params.push(single[0]);
    }
  }
  return params;
}

export function makeFixture(profile, capacity) {
  const { degree, interior, seed } = profile;
  const knots = Float32Array.from([...new Array(degree + 1).fill(0), ...interior, ...new Array(degree + 1).fill(1)]);
  const controlCount = knots.length - degree - 1;
  const pointRandom = random(seed);
  const controls = Float32Array.from({ length: controlCount * DIMENSIONS }, () => pointRandom() * 4 - 2);
  const edges = boundarySamples(knots);
  const parameters = [0, 1].map(variant => {
    const next = random(seed + 1747 * variant);
    const input = Float32Array.from({ length: capacity }, () => next());
    input.set(edges, 0);
    return input;
  });
  return { degree, knots, controls, controlCount, parameters, edges };
}
