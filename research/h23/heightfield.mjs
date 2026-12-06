import { allocate, fill } from '../v14/scalar.mjs';
import { fail } from './comparison.mjs';

export const heightfieldId = 'v14-heightfield-exposure-top/v1';
const triangleCorners = [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]];
const edges = [[-1, 0, 1], [1, 0, 2], [0, -1, 4], [0, 1, 8]];

export function scalarHeightfield({ side, seed }) {
  const mesh = allocate(side);
  fill(side, seed, mesh);
  return mesh;
}

export function referenceHeightfield({ side, seed }) {
  if (!Number.isInteger(side) || side < 1 || side > 256 || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    fail('input', { side, seed });
  }
  const u32 = number => BigInt.asUintN(32, number);
  const height = (x, z) => {
    const a = u32(BigInt(Math.floor(x / 4) + seed) * 0x85ebca6bn);
    const b = u32(BigInt(Math.floor(z / 4) + seed) * 0xc2b2ae35n);
    const mixed = a ^ b;
    const second = u32((mixed ^ (mixed >> 16n)) * 0x7feb352dn);
    return 1 + Number((second ^ (second >> 15n)) % 4n);
  };
  const heights = Array.from({ length: side * side }, (_, i) => height(i % side, Math.floor(i / side)));
  const at = (x, z) => x >= 0 && x < side && z >= 0 && z < side ? heights[x + z * side] : 0;
  const masks = heights.map((top, index) => {
    const x = index % side, z = Math.floor(index / side);
    return edges.reduce((bits, [dx, dz, weight]) => x + dx < 0 || x + dx >= side ||
      z + dz < 0 || z + dz >= side || top > at(x + dx, z + dz) ? bits + weight : bits, 0);
  });
  const vertices = [];
  heights.forEach((top, index) => {
    const x = index % side, z = Math.floor(index / side);
    for (const [dx, dz] of triangleCorners) vertices.push(x + dx, top, z + dz, 32 + masks[index]);
  });
  return { heights, masks, vertices };
}

export function compareHeightfield(input, actual, expected = referenceHeightfield(input)) {
  for (const buffer of ['heights', 'masks', 'vertices']) {
    const reference = expected[buffer], result = actual[buffer];
    if (result?.length !== reference.length) fail('shape', { buffer, expected: reference.length, actual: result?.length });
    const first = reference.findIndex((value, index) => value !== result[index]);
    if (first >= 0) fail(buffer, { index: first, expected: reference[first], actual: result[first] });
  }
  return { cells: expected.heights.length, vertices: expected.vertices.length / 4 };
}

export function compareHeightRaster({ side, width, height }, pixels, { heights, masks }) {
  if (pixels.length !== width * height * 4) fail('image-size', { bytes: pixels.length, width, height });
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const tile = Math.floor((col + 0.5) * side / width) + Math.floor((row + 0.5) * side / height) * side;
      const offset = (row * width + col) * 4;
      const expected = [79 + 6 * heights[tile], 115 - 3 * masks[tile], 86, 255];
      if (!expected.every((byte, channel) => pixels[offset + channel] === byte)) {
        fail('raster', { col, row, tile, expected, actual: Array.from(pixels.slice(offset, offset + 4)) });
      }
    }
  }
}

export function heightCases(count, seed) {
  const sides = [1, 2, 4, 5, 7, 8, 9, 15, 16, 17];
  const result = sides.flatMap(side => [0, 1, 0x7fffffff, 0xffffffff].map(seed => ({ side, seed })));
  result.push({ side: 32, seed }, { side: 63, seed }, { side: 128, seed }, { side: 256, seed });
  let next = seed;
  for (let trial = 0; trial < count; trial++) {
    next = (Math.imul(next, 1664525) + 1013904223) >>> 0;
    result.push({ side: sides[trial % sides.length], seed: next });
  }
  return result;
}
