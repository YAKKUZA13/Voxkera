/**
 * Voxel-stamp primitives (Phase P-MO, research §15.3).
 *
 * REWRITTEN as voxel-stamps (NOT triangle meshes, as in forge): box → filled cuboid
 * of voxels; cylinder → Bresenham-circle per layer; hip_roof → stepped pyramid.
 * Each stamp returns Voxel[] in local coordinates (XZ-centered, base y=0).
 *
 * VoxelStampRegistry implements shared PrimitiveRegistry (bbox for compile) AND gives
 * stamp(params) for assembleRecipe (IR → Voxel[]). Placement = union voxel stamps.
 */
import { box3, cube } from '../voxel-helpers.js';
import type { Voxel } from '../types.js';
import { shade } from '../color.js';
import type { RGB } from '../types.js';
import type { AssetDef, BBox, ParamDef, ParamValue, ParamMap } from '@voxkera/engine-recipe';
import { sdfToVoxels, sdRoundCone, sdSphere, unionSdf, type SDF } from '../voxel-sdf.js';

export interface StampResult {
  voxels: Voxel[];
  bbox: BBox;
}

/** Primitive record in registry: id → { bbox(params), stamp(params), defaultParams() }. */
export interface StampEntry {
  bbox(params: ParamMap): BBox;
  stamp(params: ParamMap): Voxel[];
  defaultParams(): ParamMap;
  /** Default material (label → palette mapping). */
  defaultMaterial: RGB;
}

const f = (p: ParamMap, k: string, def: number): number => {
  const v = p[k];
  return v && 'Float' in v ? v.Float : def;
};
const u = (p: ParamMap, k: string, def: number): number => {
  const v = p[k];
  return v && 'Uint' in v ? v.Uint : def;
};

// ── stamp helpers (local coordinates: XZ-centered, base y=0) ─────────────────

/** Cuboid w×h×d, filled with voxels (w,h,d in "coarse" units, rounded). */
function boxStamp(w: number, h: number, d: number, color: RGB): Voxel[] {
  const v: Voxel[] = [];
  const iw = Math.max(1, Math.round(w));
  const ih = Math.max(1, Math.round(h));
  const id = Math.max(1, Math.round(d));
  const x0 = -Math.floor(iw / 2);
  const z0 = -Math.floor(id / 2);
  box3(v, x0, x0 + iw - 1, 0, ih - 1, z0, z0 + id - 1, color);
  return v;
}

/** Cylinder radius r, height h: Bresenham-circle per layer (research §15.3). */
function cylinderStamp(r: number, h: number, segments: number, color: RGB): Voxel[] {
  const v: Voxel[] = [];
  const ir = Math.max(1, Math.round(r));
  const ih = Math.max(1, Math.round(h));
  void segments;
  for (let y = 0; y < ih; y++) {
    for (let x = -ir; x <= ir; x++) {
      for (let z = -ir; z <= ir; z++) {
        if (x * x + z * z <= ir * ir) cube(v, x, y, z, color);
      }
    }
  }
  return v;
}

/** Hip roof: stepped pyramid w×d, narrows upward for h layers. */
function hipRoofStamp(w: number, h: number, d: number, color: RGB): Voxel[] {
  const v: Voxel[] = [];
  const iw = Math.max(1, Math.round(w));
  const ih = Math.max(1, Math.round(h));
  const id = Math.max(1, Math.round(d));
  for (let y = 0; y < ih; y++) {
    const inset = Math.floor((y / Math.max(1, ih - 1)) * Math.min(iw, id) * 0.5);
    const cw = iw - inset * 2;
    const cd = id - inset * 2;
    if (cw <= 0 || cd <= 0) break;
    const x0 = -Math.floor(cw / 2);
    const z0 = -Math.floor(cd / 2);
    for (let x = x0; x <= x0 + cw - 1; x++) {
      for (let z = z0; z <= z0 + cd - 1; z++) {
        const edge = x === x0 || x === x0 + cw - 1 || z === z0 || z === z0 + cd - 1;
        if (y === 0 || edge || y === ih - 1) cube(v, x, y, z, color);
      }
    }
  }
  return v;
}

/** Wedge roof: single-slope — simplified as beveled box. */
function wedgeRoofStamp(w: number, h: number, d: number, color: RGB): Voxel[] {
  const v: Voxel[] = [];
  const iw = Math.max(1, Math.round(w));
  const ih = Math.max(1, Math.round(h));
  const id = Math.max(1, Math.round(d));
  for (let y = 0; y < ih; y++) {
    const trim = Math.floor((y / Math.max(1, ih)) * (id / 2));
    const cd = id - trim;
    const z0 = -Math.floor(cd / 2);
    for (let x = -Math.floor(iw / 2); x <= Math.floor((iw - 1) / 2); x++) {
      for (let z = z0; z <= z0 + cd - 1; z++) cube(v, x, y, z, color);
    }
  }
  return v;
}

// ── SDF stamps (M3 D11: horns/crystals — smooth-details via sdfToVoxels) ──────

/** Horn: round-cone (narrow base → sharp tip), curved upward. */
function hornStamp(rBase: number, length: number, color: RGB): Voxel[] {
  const r1 = Math.max(0.2, rBase);
  const r2 = Math.max(0.08, rBase * 0.25);
  const h = Math.max(1, Math.round(length));
  const sdf: SDF = (p) => sdRoundCone(p, r1, r2, h);
  const vox = sdfToVoxels(sdf, { min: [-r1 - 1, 0, -r1 - 1], max: [r1 + 1, h, r1 + 1] }, color);
  return vox;
}

/** Crystal: octahedron-like rhombus (two cones base-to-base) via sphere union. */
function crystalStamp(r: number, h: number, color: RGB): Voxel[] {
  const ir = Math.max(0.4, r);
  const ih = Math.max(1, Math.round(h));
  const half = ih / 2;
  const top: SDF = (p) => {
    const d = sdRoundCone([p[0], p[1] - (ih - half), p[2]], ir * 0.5, 0.1, half);
    return d;
  };
  const bot: SDF = (p) => {
    const d = sdRoundCone([p[0], p[1] - half, p[2]], 0.1, ir * 0.5, half);
    return d;
  };
  const sdf = unionSdf(top, bot);
  return sdfToVoxels(sdf, { min: [-ir - 1, 0, -ir - 1], max: [ir + 1, ih, ir + 1] }, color);
}

/** Octahedron-crystal via sdSphere (simple, cheap) for small accents. */
function gemStamp(r: number, color: RGB): Voxel[] {
  const ir = Math.max(0.3, r);
  const sdf: SDF = (p) => sdSphere([p[0], p[1] - ir, p[2]], ir);
  return sdfToVoxels(sdf, { min: [-ir - 1, 0, -ir - 1], max: [ir + 1, ir * 2, ir + 1] }, color);
}

// ── D4/D5: exact roof geometry (Hip apex / shingledHipRoof per-shingle hue-jitter) ──

/** Seeded hash (mulberry32-style) for per-shingle jitter. */
function roofHash(seed: number, i: number): number {
  let h = (seed * 374761393 + i * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Shingled hip roof (D5): hip-roof laid out with individual shingles (courses),
 * each with seeded hue/scale-variation (research §15.2F). w×d — base, h — height
 * to apex, overhang — eaves, courseStep — shingle course height.
 */
function shingledHipRoofStamp(
  w: number, h: number, d: number, overhang: number, courseStep: number, shingleW: number, seed: number, baseColor: RGB
): Voxel[] {
  const v: Voxel[] = [];
  const iw = Math.max(2, Math.round(w + overhang * 2));
  const id = Math.max(2, Math.round(d + overhang * 2));
  const ih = Math.max(1, Math.round(h));
  const ics = Math.max(1, Math.round(courseStep));
  const isw = Math.max(1, Math.round(shingleW));
  const halfDiag = Math.min(iw, id) / 2;
  for (let y = 0; y < ih; y += ics) {
    const t = y / Math.max(1, ih - 1);
    const inset = Math.floor(t * halfDiag);
    const cw = iw - inset * 2;
    const cd = id - inset * 2;
    if (cw <= 0 || cd <= 0) continue;
    const x0 = -Math.floor(cw / 2);
    const z0 = -Math.floor(cd / 2);
    let shIdx = 0;
    for (let x = x0; x <= x0 + cw - 1; x += isw) {
      for (let z = z0; z <= z0 + cd - 1; z += isw) {
        const rnd = roofHash(seed, shIdx++);
        const factor = 0.85 + rnd * 0.3; // 0.85..1.15
        const col = shade(baseColor, factor);
        const sw = Math.min(isw, x0 + cw - x);
        const sd = Math.min(isw, z0 + cd - z);
        for (let dx = 0; dx < sw; dx++) {
          for (let dz = 0; dz < sd; dz++) {
            for (let dy = 0; dy < ics; dy++) {
              cube(v, x + dx, y + dy, z + dz, col);
            }
          }
        }
      }
    }
  }
  return v;
}

// ── registry ─────────────────────────────────────────────────────────────────


function entry(
  bboxFn: (p: ParamMap) => BBox,
  stampFn: (p: ParamMap) => Voxel[],
  defaults: ParamMap,
  mat: RGB
): StampEntry {
  return { bbox: bboxFn, stamp: stampFn, defaultParams: () => ({ ...defaults }), defaultMaterial: mat };
}

/** Bbox of box-primitive (XZ-centered, base y=0). */
function boxBBox(w: number, h: number, d: number): BBox {
  return { min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2] };
}

/** VoxelStampRegistry — implements shared PrimitiveRegistry + stamp-provider. */
export interface StampRegistryOptions {
  /** Optional named colors for default primitive materials. Unspecified colors are neutral gray. */
  colors?: Readonly<Record<string, RGB>>;
  resolveMaterial?: (label: string | null | undefined) => RGB | undefined;
}
export class VoxelStampRegistry {
  private entries = new Map<string, StampEntry>();

  private color(id: string): RGB { return this.options.colors?.[id] ?? [0.5, 0.5, 0.5]; }
  materialColor(label: string | null | undefined): RGB | undefined { return this.options.resolveMaterial?.(label); }
  constructor(private readonly options: StampRegistryOptions = {}) {
    this.register('box', entry(
      (p) => boxBBox(f(p, 'w', 1), f(p, 'h', 1), f(p, 'd', 1)),
      (p) => boxStamp(f(p, 'w', 1), f(p, 'h', 1), f(p, 'd', 1), this.color('stone')),
      { w: { Float: 1 }, h: { Float: 1 }, d: { Float: 1 } },
      this.color('stone')
    ));
    this.register('slab', entry(
      (p) => boxBBox(f(p, 'w', 4), f(p, 'h', 0.5), f(p, 'd', 4)),
      (p) => boxStamp(f(p, 'w', 4), f(p, 'h', 0.5), f(p, 'd', 4), (this.materialColor('grass') ?? this.color('moss'))),
      { w: { Float: 4 }, h: { Float: 0.5 }, d: { Float: 4 } },
      this.color('moss')
    ));
    this.register('cylinder', entry(
      (p) => { const r = f(p, 'r', 1); return { min: [-r, 0, -r], max: [r, f(p, 'h', 1), r] }; },
      (p) => cylinderStamp(f(p, 'r', 1), f(p, 'h', 1), u(p, 'segments', 8), this.color('stone')),
      { r: { Float: 1 }, h: { Float: 1 }, segments: { Uint: 8 } },
      this.color('stone')
    ));
    this.register('hip_roof', entry(
      (p) => boxBBox(f(p, 'w', 4), f(p, 'h', 1.5), f(p, 'd', 4)),
      (p) => hipRoofStamp(f(p, 'w', 4), f(p, 'h', 1.5), f(p, 'd', 4), this.color('woodDark')),
      { w: { Float: 4 }, h: { Float: 1.5 }, d: { Float: 4 } },
      this.color('woodDark')
    ));
    this.register('wedge_roof', entry(
      (p) => boxBBox(f(p, 'w', 4), f(p, 'h', 1), f(p, 'd', 4)),
      (p) => wedgeRoofStamp(f(p, 'w', 4), f(p, 'h', 1), f(p, 'd', 4), this.color('woodDark')),
      { w: { Float: 4 }, h: { Float: 1 }, d: { Float: 4 } },
      this.color('woodDark')
    ));
    this.register('barrel_vault', entry(
      (p) => { const r = f(p, 'r', 0.5); return { min: [-f(p, 'w', 1) / 2, 0, -r], max: [f(p, 'w', 1) / 2, r * 2, r] }; },
      (p) => {
        const full = cylinderStamp(f(p, 'r', 0.5), f(p, 'r', 0.5), 8, this.color('stone'));
        const w = Math.max(1, Math.round(f(p, 'w', 1)));
        const out: Voxel[] = [];
        for (let dx = 0; dx < w; dx++) for (const v of full) out.push({ ...v, x: v.x + dx - Math.floor(w / 2) });
        return out;
      },
      { w: { Float: 1 }, d: { Float: 0.8 }, r: { Float: 0.5 }, segments: { Uint: 8 } },
      this.color('stone')
    ));
    // ── SDF stamps (M3 D11): horns/crystals for recipe-structures ──
    this.register('horn', entry(
      (p) => { const r = f(p, 'r', 0.6); const h = f(p, 'h', 4); return { min: [-r - 1, 0, -r - 1], max: [r + 1, h, r + 1] }; },
      (p) => hornStamp(f(p, 'r', 0.6), f(p, 'h', 4), this.color('boneDark')),
      { r: { Float: 0.6 }, h: { Float: 4 } },
      this.color('boneDark')
    ));
    this.register('crystal', entry(
      (p) => { const r = f(p, 'r', 1); const h = f(p, 'h', 3); return { min: [-r - 1, 0, -r - 1], max: [r + 1, h, r + 1] }; },
      (p) => crystalStamp(f(p, 'r', 1), f(p, 'h', 3), this.color('boneDark')),
      { r: { Float: 1 }, h: { Float: 3 } },
      this.color('boneDark')
    ));
    this.register('gem', entry(
      (p) => { const r = f(p, 'r', 0.6); return { min: [-r - 1, 0, -r - 1], max: [r + 1, r * 2, r + 1] }; },
      (p) => gemStamp(f(p, 'r', 0.6), this.color('boneDark')),
      { r: { Float: 0.6 } },
      this.color('boneDark')
    ));
    // ── D5: shingledHipRoof (per-shingle hue-jitter, research §15.2F) ──
    this.register('shingled_hip_roof', entry(
      (p) => { const ov = f(p, 'overhang', 0.4); return { min: [-f(p, 'w', 4) / 2 - ov, 0, -f(p, 'd', 4) / 2 - ov], max: [f(p, 'w', 4) / 2 + ov, f(p, 'h', 2), f(p, 'd', 4) / 2 + ov] }; },
      (p) => shingledHipRoofStamp(
        f(p, 'w', 4), f(p, 'h', 2), f(p, 'd', 4), f(p, 'overhang', 0.4),
        f(p, 'course_step', 1), f(p, 'shingle_w', 1), u(p, 'seed', 7), this.color('woodDark')
      ),
      { w: { Float: 4 }, h: { Float: 2 }, d: { Float: 4 }, overhang: { Float: 0.4 }, course_step: { Float: 1 }, shingle_w: { Float: 1 }, seed: { Uint: 7 } },
      this.color('woodDark')
    ));
    // scatter assets (simplified stamps)
    this.register('pebble', entry(
      () => ({ min: [-0.3, 0, -0.3], max: [0.3, 0.3, 0.3] }),
      () => boxStamp(0.6, 0.4, 0.6, this.color('stoneLight')),
      { size: { Float: 1 } },
      this.color('stoneLight')
    ));
    this.register('grass_tuft', entry(
      () => ({ min: [-0.3, 0, -0.3], max: [0.3, 0.6, 0.3] }),
      () => boxStamp(0.5, 0.8, 0.5, this.color('moss')),
      { size: { Float: 1 } },
      this.color('moss')
    ));
    this.register('moss_patch', entry(
      () => ({ min: [-0.5, 0, -0.5], max: [0.5, 0.3, 0.5] }),
      () => boxStamp(1, 0.4, 1, shade(this.color('moss'), 0.8)),
      { size: { Float: 1 } },
      shade(this.color('moss'), 0.8)
    ));
    this.register('ivy_patch', entry(
      () => ({ min: [-0.5, 0, -0.2], max: [0.5, 1, 0.2] }),
      () => boxStamp(1, 1.5, 0.4, shade(this.color('moss'), 1.2)),
      { size: { Float: 1 } },
      shade(this.color('moss'), 1.2)
    ));
    this.register('flower_head', entry(
      () => ({ min: [-0.2, 0, -0.2], max: [0.2, 0.5, 0.2] }),
      () => boxStamp(0.4, 0.7, 0.4, this.color('stoneLight')),
      { size: { Float: 1 } },
      this.color('stoneLight')
    ));
    this.register('smoke_column', entry(
      (p) => ({ min: [-0.5, 0, -0.5], max: [0.5, f(p, 'height', 2), 0.5] }),
      (p) => boxStamp(f(p, 'width', 0.9), f(p, 'height', 2.2), f(p, 'width', 0.9), shade(this.color('stoneLight'), 1.4)),
      { height: { Float: 2.2 }, width: { Float: 0.9 }, puffs: { Uint: 4 }, seed: { Uint: 7 } },
      shade(this.color('stoneLight'), 1.4)
    ));
  }

  register(id: string, e: StampEntry): void { this.entries.set(id, e); }

  /** PrimitiveRegistry: bbox for compile. */
  primitiveFor(asset: string): { boundingBox(params: ParamMap): BBox } | undefined {
    const e = this.entries.get(asset);
    return e ? { boundingBox: (p: ParamMap) => e.bbox(p) } : undefined;
  }
  /** PrimitiveRegistry: def (params) for scatter scale-jitter. */
  getDef(asset: string): AssetDef | undefined {
    const e = this.entries.get(asset);
    if (!e) return undefined;
    const dp = e.defaultParams();
    const params: ParamDef[] = Object.entries(dp).map(([k, v]: [string, ParamValue]) => ({
      name: k,
      kind: 'Float' in v ? 'Float' : 'Uint',
      default: v,
      min: 0, max: 100, step: 0.01
    }));
    return { id: asset, display_name: asset, icon: '', params, generator: 'voxel-stamp' };
  }

  /** stamp-provider for assembleRecipe. */
  stamp(asset: string, params: ParamMap): Voxel[] {
    const e = this.entries.get(asset);
    if (!e) return [];
    const full = { ...e.defaultParams(), ...params };
    return e.stamp(full);
  }
  materialFor(asset: string): RGB {
    return this.entries.get(asset)?.defaultMaterial ?? this.color('stone');
  }
}

/**
 * assembleRecipe: compiled v2 IR (PartV2[]) → master Voxel[] (Phase P-MO).
 * For each part: stamp(params) from registry, transform by position/rotation
 * (yaw 90°-multiple rotation of local (x,z) + translation position), union last-wins by cell.
 * Color = materialColor(part.label) || registry.materialFor(part.asset) + hueVariant.
 */
export function assembleRecipe(
  parts: { id: string; asset: string; params: ParamMap; position: [number, number, number]; rotation: [number, number, number]; label?: string | null }[],
  registry: VoxelStampRegistry
): Voxel[] {
  const cells = new Map<string, RGB>();
  for (const part of parts) {
    const local = registry.stamp(part.asset, part.params);
    if (local.length === 0) continue;
    const color = registry.materialColor(part.label) ?? registry.materialFor(part.asset);
    const yaw = part.rotation[1] ?? 0;
    const q = (((Math.round(yaw / 90) % 4) + 4) % 4); // 0..3 quarters
    const px = Math.round(part.position[0]);
    const py = Math.round(part.position[1]);
    const pz = Math.round(part.position[2]);
    for (const v of local) {
      // rotation (x,z) by q×90°
      let rx = v.x, rz = v.z;
      for (let i = 0; i < q; i++) { const tmp = rx; rx = -rz; rz = tmp; }
      const key = `${px + rx},${py + v.y},${pz + rz}`;
      cells.set(key, color); // last-wins
    }
  }
  const out: Voxel[] = [];
  for (const [key, color] of cells) {
    const [xs, ys, zs] = key.split(',');
    out.push({ x: +xs!, y: +ys!, z: +zs!, sx: 1, sy: 1, sz: 1, color });
  }
  return out;
}
