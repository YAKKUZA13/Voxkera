import type { RGB } from './types.js';
import { shade, desaturate } from './color.js';
export interface PaletteEntry { label: string; base: RGB }
export const PALETTE_MAX = 256;
/** Value-variation magnitude (±) for X_b/X_c (research §15.2B: 6-8%). */
const VALUE_VARIANT = 0.08;
/** Hue-shift magnitude (±deg) for X_c. */
const HUE_DEG = 4;

/** Hue shift of a color in (desaturated) RGB space (approximation ±hue°). */
function hueShift([r, g, b]: RGB, deg: number): RGB {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const nr = r * cos - g * sin * 0.3;
  const ng = r * sin * 0.3 + g * cos;
  return [
    Math.max(0, Math.min(1, nr)),
    Math.max(0, Math.min(1, ng)),
    Math.max(0, Math.min(1, b))
  ];
}


/** Palette algorithms with explicitly supplied colors and fallback. */
export function createIndexedPalette(entries: readonly PaletteEntry[], fallback: RGB) {
  /** Canonical indexed palette (≤255): for each entry → [base, _b, _c]. */
  const INDEXED_PALETTE: RGB[] = (() => {
    const out: RGB[] = [];
    for (const e of entries) {
      out.push(e.base);
      out.push(shade(e.base, 1 - VALUE_VARIANT));       // X_b (darker)
      out.push(desaturate(hueShift(shade(e.base, 1 + VALUE_VARIANT), HUE_DEG), 0.2)); // X_c (lighter + hue)
    }
    return out;
  })();

  /** Map label → base index in INDEXED_PALETTE (3 slots: base, _b, _c). */
  const PALETTE_LABEL_BASE: Map<string, number> = (() => {
    const m = new Map<string, number>();
    entries.forEach((e, i) => m.set(e.label, i * 3));
    return m;
  })();



  /**
   * snapToPalette: nearest-neighbor in weighted-RGB space → index (0..len-1).
   * For color consistency (debris, visual hull, import).
   */
  function snapToPalette(rgb: RGB): number {
    let best = 0;
    let bestD = Infinity;
    const wr = 0.3, wg = 0.59, wb = 0.11;
    for (let i = 0; i < INDEXED_PALETTE.length; i++) {
      const p = INDEXED_PALETTE[i]!;
      const dr = (p[0] - rgb[0]) * wr;
      const dg = (p[1] - rgb[1]) * wg;
      const db = (p[2] - rgb[2]) * wb;
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  /** Returns RGB by palette index (out-of-bounds → black). */
  function paletteIndexToRGB(i: number): RGB {
    if (i < 0 || i >= INDEXED_PALETTE.length) return [0, 0, 0];
    return INDEXED_PALETTE[i]!;
  }

  /**
   * hueVariant: returns index of one of 3 variants (X / X_b / X_c) by seeded hash.
   * For procedural color variety of characters (P4 kit-assembler, shingles P-MO).
   * @param baseLabel base color label (e.g. 'stone')
   * @param seed deterministic seed (rng-value 0..1 or int)
   */
  function hueVariant(baseLabel: string, seed: number): number {
    const base = PALETTE_LABEL_BASE.get(baseLabel);
    if (base === undefined) return snapToPalette(fallback);
    const h = Math.sin(seed * 99.13 + baseLabel.length * 7.7) * 43758.5453;
    const r = h - Math.floor(h); // [0,1)
    const variant = r < 0.5 ? 0 : r < 0.78 ? 1 : 2;
    return base + variant;
  }

  return {INDEXED_PALETTE, PALETTE_LABEL_BASE, snapToPalette, paletteIndexToRGB, hueVariant};
}
