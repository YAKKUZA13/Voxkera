import { colors } from './world.js';

export type LodStep = 2 | 4;
export const lodCollar = 2;

/** Lower the sampling resolution inside the collar and leave the authoritative halo intact. */
export function coarsenHalo(halo: Uint8Array, side: number, step: LodStep) {
  const stride = side + 2;
  if ((step !== 2 && step !== 4) || (side - 2 * lodCollar) % step || halo.length !== stride ** 3) {
    throw new RangeError('Invalid terrain LOD grid');
  }
  const coarse = halo.slice(), counts = new Uint16Array(colors.length);
  const first = 1 + lodCollar, end = side + 1 - lodCollar, tile = stride * stride;
  const minimum = step ** 3 / 2;
  for (let z = first; z < end; z += step) for (let y = first; y < end; y += step) for (let x = first; x < end; x += step) {
    counts.fill(0);
    for (let dz = 0; dz < step; dz++) for (let dy = 0; dy < step; dy++) {
      const start = (z + dz) * tile + (y + dy) * stride + x;
      for (let dx = 0; dx < step; dx++) counts[halo[start + dx]]++;
    }
    let material = 0;
    if (counts[0] <= minimum) {
      material = 1;
      for (let id = 2; id < counts.length; id++) if (counts[id] > counts[material]) material = id;
    }
    for (let dz = 0; dz < step; dz++) for (let dy = 0; dy < step; dy++) {
      const start = (z + dz) * tile + (y + dy) * stride + x;
      coarse.fill(material, start, start + step);
    }
  }
  return coarse;
}

export function useDistantTerrain(wasDistant: boolean, distanceSquared: number, side: number) {
  const threshold = side * (wasDistant ? 2.5 : 3.5);
  return distanceSquared > threshold * threshold;
}
