import type { RGB } from './types.js';
/** Lighten/darken RGB (factor >1 lighter, <1 darker). */
export function shade([r, g, b]: RGB, factor: number): RGB {
  return [Math.min(1, r * factor), Math.min(1, g * factor), Math.min(1, b * factor)];
}

/** Reduce saturation toward gray (sat=0 → pure luma, sat=1 → unchanged). */
export function desaturate([r, g, b]: RGB, sat = 0.25): RGB {
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  return [luma + (r - luma) * sat, luma + (g - luma) * sat, luma + (b - luma) * sat];
}

