import { haloIndex } from './voxel-faces.mjs';

function chunk(name, side, origin, materialAt, generation = 1) {
  const halo = new Uint8Array((side + 2) ** 3);
  for (let z = -1; z <= side; z++) {
    for (let y = -1; y <= side; y++) {
      for (let x = -1; x <= side; x++) {
        halo[haloIndex(side, x, y, z)] = materialAt(x, y, z);
      }
    }
  }
  return { name, input: { origin, side, halo }, generation };
}

const contains = (side, ...point) => point.every(value => value >= 0 && value < side);
const materialHash = (x, y, z) => 1 + ((x + 2 * y + z) % 3 + 3) % 3;

export function fixedCases() {
  const origin = [-21, 0, -7];
  const seam = xStart => (x, y, z) => y === 0 && z === 0 && [-1, 0, 1, 2].includes(xStart + x) ? 2 : 0;
  const single = (x, y, z) => x === 0 && y === 0 && z === 0 ? 2 : 0;
  return [
    chunk('empty', 2, origin, () => 0),
    chunk('one', 1, origin, single),
    chunk('solid', 3, origin, (...point) => contains(3, ...point) ? 1 : 0),
    chunk('checkerboard', 4, origin, (x, y, z) => contains(4, x, y, z) && (x + y + z) % 2 === 0 ? materialHash(x, y, z) : 0),
    chunk('thin-wall', 4, origin, (x, y, z) => contains(4, x, y, z) && x === 2 ? materialHash(x, y, z) : 0),
    chunk('closed-cavity', 3, origin, (...point) => contains(3, ...point) && point.some(value => value !== 1) ? 1 : 0),
    chunk('seam-left', 2, [-2, 0, 0], seam(-2)),
    chunk('seam-right', 2, [0, 0, 0], seam(0)),
    chunk('halo-ao', 2, origin, (x, y, z) => single(x, y, z) || (x === -1 && y === 1 && z <= 0 ? 3 : 0)),
    chunk('only-halo', 2, origin, (...point) => contains(2, ...point) ? 0 : 1),
    chunk('large-origin', 1, [2 ** 52 - 1024, -(2 ** 52 - 1024), 0], single),
    chunk('sparse-fallback', 16, origin, (...point) => point.every(value => value === 15) ? 1 : single(...point)),
    chunk('dense-16', 16, origin, (x, y, z) => contains(16, x, y, z) && y < (3 + x + z) % 7 ? materialHash(x, y, z) : 0),
    chunk('edit-before', 2, origin, single, 14),
    chunk('edit-after', 2, origin, (x, y, z) => y === 0 && z === 0 && (x === 0 || x === 1) ? 3 : 0, 15),
  ];
}

const densities = [0, 0.06, 0.2, 0.5, 0.85, 1];

export function randomCase(seed, index) {
  let state = (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const side = 1 + Math.floor(next() * 5);
  const origin = [0, 1, 2].map(() => Math.floor(next() * 101) - 50);
  const profile = index % densities.length;
  return chunk(`random-${index}`, side, origin, (x, y, z) => {
    const inside = contains(side, x, y, z);
    const density = inside ? densities[profile] : index % 4 === 0 ? 0 : 0.25;
    return next() < density ? 1 + Math.floor(next() * 3) : 0;
  });
}

export function* invalidInputs() {
  const { input } = fixedCases()[1];
  yield { name: 'short-halo', input: { ...input, halo: input.halo.slice(1) } };
  yield { name: 'oversized-chunk', input: { ...input, side: 65 } };
  yield { name: 'invalid-origin', input: { ...input, origin: [0, 0, NaN] } };
  const halo = input.halo.slice();
  halo[0] = 4;
  yield { name: 'unknown-material', input: { ...input, halo } };
}
