import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import { computeGreedyGeometry, type GreedyGeometry, type PartNode } from '@voxkera/voxel-core';
import type {
  CharacterInstance,
  CharacterInstantiateOptions,
  CharacterTemplate,
  CharacterTemplateOptions,
} from './character-types.js';

export interface CharacterLodOptions extends CharacterTemplateOptions {
  /** Nominal rest height in render pixels. Defaults to [192, 96]. */
  thresholds?: readonly [number, number];
  /** Half-width of each dead band in pixels. Defaults to 12. */
  hysteresis?: number;
  compactMaterials?: boolean;
}
export interface CharacterLodInstance extends CharacterInstance {
  readonly lod: {
    readonly level: 0 | 1 | 2;
    readonly pixels: number;
    update(camera: Camera): void;
  };
}
export interface CharacterLodTemplate extends CharacterTemplate {
  instantiate(options?: CharacterInstantiateOptions): CharacterLodInstance;
}
export interface CharacterLodReport {
  readonly triangles: readonly [number, number, number];
  readonly switches: readonly {
    part: string;
    level: 1 | 2;
    before: number;
    after: number;
    rms: number;
  }[];
  readonly paletteBytes: number;
}

type Candidate = { part: string; before: number; after: number; rms: number };
export const lodKey = (part: string) => '\0lod:' + part;

// A greedy quad is a rectangle in model grid space. Enumerate its covered
// unit faces in a right-handed (axis, u, v) basis, including side and label.
// CharacterRecipeV1 coordinates fit in [-320,320] and palette IDs in [0,31].
function faces(g: GreedyGeometry, visit: (key: number, q: number) => void) {
  for (let q = 0; q < g.indices.length / 6; q++) {
    const p = q * 12;
    const axis = g.normals[p] ? 0 : g.normals[p + 1] ? 1 : 2;
    const u = (axis + 1) % 3,
      v = (axis + 2) % 3;
    const plane = g.positions[p + axis]! + 0.5 + 321;
    const a = g.positions[p + u]! + 0.5 + 321,
      b = g.positions[p + v]! + 0.5 + 321;
    const endA = g.positions[p + 6 + u]! + 0.5 + 321,
      endB = g.positions[p + 6 + v]! + 0.5 + 321;
    const side = 2 * axis + Number(g.normals[p + axis]! > 0);
    const prefix = ((g.materialIds?.[q] ?? 0) * 6 + side) * 1024 + plane;
    for (let i = a; i < endA; i++)
      for (let j = b; j < endB; j++) visit((prefix * 1024 + i) * 1024 + j, q);
  }
}

// Repartition without AO seams. Transfer baked lighting rather than rendering
// the unshaded mesh. A different material or missing/duplicate face rejects
// the entire candidate. Each part has at most one extra GPU buffer set.
function simplify(part: PartNode, source: GreedyGeometry) {
  if (source.indices.length <= 36) return;
  const target = computeGreedyGeometry(part.voxels, true);
  if (target.indices.length > source.indices.length * 0.9) return;
  const owners = new Map<number, number>();
  const n = target.indices.length / 6;
  const sums = new Float64Array(n * 3),
    squares = new Float64Array(n),
    counts = new Uint32Array(n);
  const exact = new Int32Array(n).fill(-1);
  let ok = true;
  faces(target, (key, q) => {
    if (owners.has(key)) ok = false;
    owners.set(key, q);
  });
  // For identical rectangles retain the exact four colours and diagonal.
  faces(source, (key, q) => {
    const t = owners.get(key);
    if (t === undefined) {
      ok = false;
      return;
    }
    owners.delete(key);
    if (
      counts[t] === 0 &&
      source.positions[q * 12] === target.positions[t * 12] &&
      source.positions[q * 12 + 1] === target.positions[t * 12 + 1] &&
      source.positions[q * 12 + 2] === target.positions[t * 12 + 2] &&
      source.positions[q * 12 + 6] === target.positions[t * 12 + 6] &&
      source.positions[q * 12 + 7] === target.positions[t * 12 + 7] &&
      source.positions[q * 12 + 8] === target.positions[t * 12 + 8]
    )
      exact[t] = q;
    counts[t]!++;
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 4; k++) {
        const x = source.colors[q * 16 + k * 4 + c]!;
        sums[t * 3 + c]! += x * 0.25;
        squares[t]! += x * x * 0.25;
      }
  });
  if (!ok || owners.size) return;
  let error = 0,
    total = 0;
  for (let t = 0; t < n; t++) {
    const q = exact[t]!;
    const count = counts[t]!;
    if (!count) return;
    total += count;
    if (q >= 0) {
      for (let i = 0; i < 16; i++) target.colors[t * 16 + i] = source.colors[q * 16 + i]!;
      for (let i = 0; i < 6; i++) target.indices[t * 6 + i] = source.indices[q * 6 + i]! + 4 * (t - q);
      continue;
    }
    error += squares[t]!;
    for (let c = 0; c < 3; c++) {
      const avg = sums[t * 3 + c]! / count;
      error -= avg * avg * count;
      for (let k = 0; k < 4; k++) target.colors[t * 16 + k * 4 + c] = avg;
    }
  }
  return { geometry: target, rms: Math.sqrt(Math.max(0, error) / (3 * total)) };
}

export function createLodPlan(options: CharacterLodOptions) {
  if (
    options.thresholds !== undefined &&
    (!Array.isArray(options.thresholds) || options.thresholds.length !== 2)
  )
    throw new RangeError('Expected two LOD thresholds');
  const [near, far] = options.thresholds ?? [192, 96];
  const band = options.hysteresis ?? 12;
  if (![near, far, band].every(Number.isFinite) || band < 0 || far <= band || near - far <= 2 * band)
    throw new RangeError('Expected positive descending LOD thresholds with non-overlapping hysteresis');
  const candidates: Candidate[] = [];
  const switches = new Map<string, 1 | 2>();
  let triangles = 0;
  return {
    near,
    far,
    band,
    switches,
    prepare(part: PartNode, source: GreedyGeometry) {
      const before = source.indices.length / 3;
      triangles += before;
      const result = simplify(part, source);
      if (!result) return;
      candidates.push({
        part: part.name,
        before,
        after: result.geometry.indices.length / 3,
        rms: result.rms,
      });
      return result.geometry;
    },
    finish(paletteBytes: number): CharacterLodReport {
      // Switch low-contrast parts first, reserving roughly half the potential
      // savings for the second threshold. Never split a single joint.
      const saving = candidates.reduce((n, c) => n + c.before - c.after, 0);
      let middle = 0;
      candidates.sort((a, b) => a.rms - b.rms);
      const rows = candidates.map((c) => {
        const level: 1 | 2 = middle < saving / 2 ? 1 : 2;
        if (level === 1) middle += c.before - c.after;
        switches.set(c.part, level);
        return { ...c, level };
      });
      return {
        triangles: [triangles, triangles - middle, triangles - saving],
        switches: rows,
        paletteBytes,
      };
    },
  };
}
export type LodPlan = ReturnType<typeof createLodPlan>;
