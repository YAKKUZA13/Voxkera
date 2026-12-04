import { mapField, voxelBounds, type Cell, type CellLookup, type VoxelBounds } from './greedy-field.js';
import { denseField, hybridField, prefersDense, type DenseKernelInput } from './greedy-palette.js';
import type { GreedyGeometry, Voxel } from './types.js';
import { AO_FACTORS, FACE_TINT_BOTTOM, FACE_TINT_SIDE, FACE_TINT_TOP } from './voxel-helpers.js';

type PlaneLookup = (layer: number, u: number, v: number) => Cell | undefined;
type Face = { key: number; levels: number };
type Sweep = { axis: number; layer: number; get: PlaneLookup; flat: boolean };
type Output = Omit<GreedyGeometry, 'materialIds'> & { materialIds?: number[] };
type Scratch = { keys: Float64Array; levels: Uint8Array };

export type GreedyProfile = {
  now: () => number; lookupMs: number; maskMs: number; mergeMs: number; emissionMs: number;
  scratchAllocations: number; scratchBytes: number; sweep: 'dense' | 'sparse';
};

const uCorners = [0, 1, 1, 0];
const vCorners = [0, 0, 1, 1];
const defaultTriangles = [0, 1, 2, 0, 2, 3];
const alternateTriangles = [0, 1, 3, 1, 2, 3];
const maxScratchCells = 128 ** 2;
const rectangleWords = 7;

export function createGreedyScratch() {
  let scratch: Scratch | undefined;
  return (cells: number, profile?: GreedyProfile) => {
    if (scratch && scratch.keys.length >= cells) return scratch;
    const result = { keys: new Float64Array(cells), levels: new Uint8Array(cells) };
    if (profile) {
      profile.scratchAllocations += 2;
      profile.scratchBytes += result.keys.byteLength + result.levels.byteLength;
    }
    if (cells <= maxScratchCells) scratch = result;
    return result;
  };
}

/** Unit voxels are rounded to cells. Later entries win at shared coordinates. */
export function computeGreedyGeometry(voxels: Voxel[], flat: boolean): GreedyGeometry {
  return meshGreedy(voxels, flat, { field: hybridField });
}

/** Internal entry point for matched storage experiments and phase measurements. */
export function meshGreedy(voxels: readonly Voxel[], flat: boolean, options: {
  field?: (voxels: readonly Voxel[], bounds: VoxelBounds) => { get: CellLookup };
  denseKernel?: (input: DenseKernelInput) => Uint32Array;
  scratch?: ReturnType<typeof createGreedyScratch>; profile?: GreedyProfile;
} = {}): GreedyGeometry {
  const { profile } = options;
  const start = profile?.now() ?? 0;
  const bounds = voxelBounds(voxels);
  const output: Output = { positions: [], normals: [], colors: [], indices: [] };
  if (bounds.hasMaterials) output.materialIds = [];
  if (!voxels.length) return output;
  if (options.denseKernel && prefersDense(voxels.length, bounds) && bounds.size.every(side => side <= 128)) {
    const field = denseField(voxels, bounds);
    const input = field.kernelInput(flat);
    if (profile) profile.lookupMs += profile.now() - start;
    const rectangles = options.denseKernel(input);
    const emissionStart = profile?.now() ?? 0;
    emitRectangles(rectangles, bounds, field.get, flat, output);
    if (profile) profile.emissionMs += profile.now() - emissionStart;
    return output;
  }
  const field = (options.field ?? mapField)(voxels, bounds);
  const sparse = bounds.volume > 4096 && bounds.volume > voxels.length * 16;
  if (profile) {
    profile.lookupMs += profile.now() - start;
    profile.sweep = sparse ? 'sparse' : 'dense';
  }
  const reserve = options.scratch ?? createGreedyScratch();
  for (let axis = 0; axis < 3; axis++) {
    const u = (axis + 1) % 3, v = (axis + 2) % 3;
    const sweep = { axis, layer: 0, get: orient(field.get, axis), flat };
    if (sparse) sparseSweep(voxels, sweep, u, v, output, profile);
    else {
      const { keys, levels } = reserve(bounds.size[u]! * bounds.size[v]!, profile);
      for (let layer = bounds.min[axis]!; layer <= bounds.max[axis]! + 1; layer++) {
        sweep.layer = layer;
        densePlane(sweep, bounds.min[u]!, bounds.min[v]!, bounds.size[u]!, bounds.size[v]!, keys, levels, output, profile);
      }
    }
  }
  return output;
}

function emitRectangles(rectangles: Uint32Array, bounds: VoxelBounds, get: CellLookup, flat: boolean, output: Output) {
  if (rectangles.length % rectangleWords !== 0) throw new RangeError('Invalid greedy rectangle packet');
  const sweeps = bounds.min.map((_, axis) => ({ axis, layer: 0, get: orient(get, axis), flat }));
  for (let i = 0; i < rectangles.length; i += rectangleWords) {
    const axis = rectangles[i]!, sweep = sweeps[axis];
    if (!sweep) throw new RangeError('Invalid greedy rectangle axis');
    const [u, v] = [(axis + 1) % 3, (axis + 2) % 3];
    sweep.layer = bounds.min[axis]! + rectangles[i + 1]!;
    const flags = rectangles[i + 6]!;
    emitQuad(sweep, bounds.min[u]! + rectangles[i + 2]!, bounds.min[v]! + rectangles[i + 3]!,
      rectangles[i + 4]!, rectangles[i + 5]!, flags & 1, flags >>> 1, output);
  }
}

function orient(get: CellLookup, axis: number): PlaneLookup {
  if (axis === 0) return get;
  if (axis === 1) return (layer, u, v) => get(v, layer, u);
  return (layer, u, v) => get(u, v, layer);
}

function shade(edgeU: boolean, edgeV: boolean, diagonal: boolean) {
  return edgeU && edgeV ? 0 : 3 - Number(edgeU) - Number(edgeV) - Number(diagonal);
}

function faceLevels(get: PlaneLookup, layer: number, u: number, v: number) {
  const left = get(layer, u - 1, v) !== undefined, right = get(layer, u + 1, v) !== undefined;
  const down = get(layer, u, v - 1) !== undefined, up = get(layer, u, v + 1) !== undefined;
  return shade(left, down, get(layer, u - 1, v - 1) !== undefined) |
    shade(right, down, get(layer, u + 1, v - 1) !== undefined) << 2 |
    shade(right, up, get(layer, u + 1, v + 1) !== undefined) << 4 |
    shade(left, up, get(layer, u - 1, v + 1) !== undefined) << 6;
}

function densePlane(sweep: Sweep, minU: number, minV: number, sizeU: number, sizeV: number,
  keys: Float64Array, levels: Uint8Array, output: Output, profile?: GreedyProfile) {
  const { layer, get, flat } = sweep;
  const maskStart = profile?.now() ?? 0;
  let offset = 0;
  for (let i = 0; i < sizeU; i++) {
    const u = minU + i;
    for (let j = 0; j < sizeV; j++, offset++) {
      const v = minV + j;
      const lo = get(layer - 1, u, v), hi = get(layer, u, v);
      if (Boolean(lo) === Boolean(hi)) {
        keys[offset] = 0;
        continue;
      }
      const cell = (lo ?? hi)!;
      const packed = flat || cell.accent ? 255 : faceLevels(get, lo ? layer : layer - 1, u, v);
      levels[offset] = packed;
      keys[offset] = cell.mergeBase + (packed & 3) * 2 + (lo ? 2 : 1);
    }
  }
  const mergeStart = profile?.now() ?? 0;
  let emissionMs = 0;
  for (let start = 0; start < offset; start++) {
    const key = keys[start]!;
    if (!key) continue;
    const packed = levels[start]!;
    const u = Math.floor(start / sizeV), v = start % sizeV;
    let width = 1, height = 1;
    if (packed % 85 === 0) {
      while (v + width < sizeV && keys[start + width] === key && levels[start + width] === packed) width++;
      for (; u + height < sizeU; height++) {
        const row = start + height * sizeV;
        let matches = true;
        for (let j = 0; j < width; j++) {
          if (keys[row + j] !== key || levels[row + j] !== packed) { matches = false; break; }
        }
        if (!matches) break;
      }
    }
    for (let i = 0; i < height; i++) {
      const row = start + i * sizeV;
      keys.fill(0, row, row + width);
    }
    const emissionStart = profile?.now() ?? 0;
    emitQuad(sweep, minU + u, minV + v, height, width, key, packed, output);
    if (profile) emissionMs += profile.now() - emissionStart;
  }
  if (profile) {
    profile.maskMs += mergeStart - maskStart;
    profile.mergeMs += Math.max(0, profile.now() - mergeStart - emissionMs);
    profile.emissionMs += emissionMs;
  }
}

function sparseSweep(voxels: readonly Voxel[], sweep: Sweep, ua: number, va: number, output: Output, profile?: GreedyProfile) {
  // Only occupied faces enter mask rows. Numeric ordering matches the rectangular sweep.
  const start = profile?.now() ?? 0;
  const planes = new Map<number, Map<number, Map<number, Face>>>();
  const { get, flat } = sweep;
  for (const voxel of voxels) {
    const point = [Math.round(voxel.x), Math.round(voxel.y), Math.round(voxel.z)];
    const own = point[sweep.axis]!, u = point[ua]!, v = point[va]!;
    const cell = get(own, u, v)!;
    for (const sign of [-1, 1]) {
      if (get(own + sign, u, v)) continue;
      const layer = own + Number(sign > 0);
      let rows = planes.get(layer);
      if (!rows) { rows = new Map(); planes.set(layer, rows); }
      let row = rows.get(u);
      if (!row) { row = new Map(); rows.set(u, row); }
      if (row.has(v)) continue;
      const levels = flat || cell.accent ? 255 : faceLevels(get, own + sign, u, v);
      row.set(v, { key: cell.mergeBase + (levels & 3) * 2 + (sign > 0 ? 2 : 1), levels });
    }
  }
  const mergeStart = profile?.now() ?? 0;
  let emissionMs = 0;
  for (const layer of sortedKeys(planes)) {
    sweep.layer = layer;
    const rows = planes.get(layer)!;
    for (const u of sortedKeys(rows)) {
      const row = rows.get(u)!;
      for (const v of sortedKeys(row)) {
        const face = row.get(v);
        if (!face) continue;
        let width = 1, height = 1;
        if (face.levels % 85 === 0) {
          while (matches(row.get(v + width), face)) width++;
          for (;;) {
            const next = rows.get(u + height);
            if (!next) break;
            let j = 0;
            while (j < width && matches(next.get(v + j), face)) j++;
            if (j < width) break;
            height++;
          }
        }
        for (let i = 0; i < height; i++) {
          const current = rows.get(u + i)!;
          for (let j = 0; j < width; j++) current.delete(v + j);
        }
        const emissionStart = profile?.now() ?? 0;
        emitQuad(sweep, u, v, height, width, face.key, face.levels, output);
        if (profile) emissionMs += profile.now() - emissionStart;
      }
    }
  }
  if (profile) {
    profile.maskMs += mergeStart - start;
    profile.mergeMs += Math.max(0, profile.now() - mergeStart - emissionMs);
    profile.emissionMs += emissionMs;
  }
}

function sortedKeys(map: ReadonlyMap<number, unknown>) { return [...map.keys()].sort((a, b) => a - b); }
function matches(candidate: Face | undefined, face: Face) {
  return candidate?.key === face.key && candidate.levels === face.levels;
}

function pushPoint(output: number[], axis: number, layer: number, u: number, v: number) {
  if (axis === 0) output.push(layer, u, v);
  else if (axis === 1) output.push(v, layer, u);
  else output.push(u, v, layer);
}

function emitQuad({ axis, layer, get, flat }: Sweep, u: number, v: number, h: number, w: number,
  key: number, packed: number, { positions, indices, normals, colors, materialIds }: Output) {
  const sign = key % 2 === 0 ? 1 : -1;
  const own = sign > 0 ? layer - 1 : layer;
  const front = own + sign;
  const { color, accent, material } = get(own, u, v)!;
  const tint = accent ? FACE_TINT_TOP : axis !== 1 ? FACE_TINT_SIDE : sign > 0 ? FACE_TINT_TOP : FACE_TINT_BOTTOM;
  const base = positions.length / 3;
  const brightness = [];
  for (let corner = 0; corner < 4; corner++) {
    const highU = uCorners[corner]!, highV = vCorners[corner]!;
    pushPoint(positions, axis, layer - .5, (highU ? u + h : u) - .5, (highV ? v + w : v) - .5);
    pushPoint(normals, axis, sign, 0, 0);
    let ao = (packed >> (corner * 2)) & 3;
    // At a merged corner, retain the first cell's accent/tint semantics even
    // when other cells quantize to the same merge key across the accent threshold.
    if (!flat && !accent && (h > 1 || w > 1)) {
      const cu = u + (highU ? h - 1 : 0), cv = v + (highV ? w - 1 : 0);
      const du = highU ? 1 : -1, dv = highV ? 1 : -1;
      ao = shade(get(front, cu + du, cv) !== undefined, get(front, cu, cv + dv) !== undefined,
        get(front, cu + du, cv + dv) !== undefined);
    }
    const factor = tint * AO_FACTORS[ao]!;
    brightness.push(factor);
    colors.push(color[0] * factor, color[1] * factor, color[2] * factor, 1);
  }
  materialIds?.push(material);
  const corners = brightness[0]! + brightness[2]! > brightness[1]! + brightness[3]! ? alternateTriangles : defaultTriangles;
  for (let i = 0; i < 6; i += 3) {
    const a = base + corners[i]!, b = base + corners[i + 1]!, c = base + corners[i + 2]!;
    indices.push(a, sign > 0 ? b : c, sign > 0 ? c : b);
  }
}
