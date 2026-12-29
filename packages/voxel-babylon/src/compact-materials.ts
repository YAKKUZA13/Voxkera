import '@babylonjs/core/Engines/Extensions/engine.rawTexture.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { CharacterSurfaces } from './character-surfaces.js';
import { createCharacterMaterial } from './character-material.js';

// Only these StandardMaterials encode the entire emission in the texture.
export const paletteEmission = new WeakSet<StandardMaterial>();

export interface MaterialRangeReport {
  originalRanges: number;
  compactRanges: number;
  uvBytes: number;
  paletteBytes: number;
}

type Range = { material: number; start: number; count: number };
type Layout = { original: Range[]; compact: Range[] };

function bindUV(mesh: Mesh, data: Uint8Array) {
  mesh.setVerticesBuffer(
    new VertexBuffer(mesh.getScene().getEngine(), data, VertexBuffer.UVKind, {
      size: 2,
      stride: 2,
      type: VertexBuffer.UNSIGNED_BYTE,
      normalized: true,
    }),
  );
}

function compatible(a: StandardMaterial, b: StandardMaterial) {
  return (
    a.alpha === 1 &&
    b.alpha === 1 &&
    a.diffuseColor.equals(b.diffuseColor) &&
    a.specularColor.equals(b.specularColor) &&
    a.useEmissiveAsIllumination === b.useEmissiveAsIllumination
  );
}

/** Keep index order, AO and vertex colours intact. Only mixed-emission runs need
 * UVs and a second StandardMaterial slot. The original slots stay usable for
 * incompatible overrides, including transparent clones. */
export function* buildCompactMaterials(
  scene: Scene,
  masters: Iterable<Mesh>,
  base: CharacterSurfaces,
  report: MaterialRangeReport,
  cooperative: boolean,
) {
  const engine = scene.getEngine();
  const palette = base.materials;
  const size = palette.length;
  const canSample =
    !engine.isWebGPU &&
    engine.version === 2 &&
    size <= 32 &&
    engine.getCaps().textureFloat &&
    engine.getCaps().maxTextureSize >= size &&
    scene.texturesEnabled;
  const emission = palette.map((m) => m.emissiveColor.clone());
  const slots = new Map<number, number>();
  const pairs = new Map<number, Set<number>>();
  const layouts = new Map<Mesh, Layout>();
  for (const mesh of masters) {
    if (cooperative) yield;
    const original = mesh.subMeshes.map((r) => ({
      material: r.materialIndex,
      start: r.indexStart,
      count: r.indexCount,
    }));
    report.originalRanges += original.length;
    const compact: Range[] = [];
    let needsUV = false;
    for (let i = 0; i < original.length; ) {
      const range = { ...original[i++]! };
      const id = range.material;
      let mixed = false;
      while (i < original.length) {
        const next = original[i]!;
        const same = emission[id]!.equals(emission[next.material]!);
        if ((!same && !canSample) || !compatible(palette[id]!, palette[next.material]!)) break;
        if (!pairs.has(id)) pairs.set(id, new Set());
        pairs.get(id)!.add(next.material);
        mixed ||= !same;
        range.count += next.count;
        i++;
      }
      if (mixed) {
        needsUV = true;
        if (!slots.has(id)) slots.set(id, size + slots.size);
        range.material = slots.get(id)!;
      }
      compact.push(range);
    }
    report.compactRanges += compact.length;
    if (compact.length === original.length) continue;
    layouts.set(mesh, { original, compact });
    if (!needsUV) continue;
    // Quantizing a texel centre to UNORM8 moves it by at most 32/510
    // texels at the V1 palette limit. All vertices of a quad use the
    // same nearest sample. Reject shared vertices with conflicting labels.
    const indices = mesh.getIndices()!;
    const uv = new Uint8Array(2 * mesh.getTotalVertices());
    for (const { material, start, count } of original) {
      const u = Math.round((255 * (material + 0.5)) / size);
      for (let i = start; i < start + count; i++) {
        const p = indices[i]! * 2;
        if (uv[p] && uv[p] !== u) throw new Error('Inconsistent palette vertex');
        uv[p] = u;
        uv[p + 1] = 128;
      }
    }
    bindUV(mesh, uv);
    report.uvBytes += uv.byteLength;
  }
  if (!layouts.size) return;

  let texture: RawTexture | undefined;
  if (slots.size) {
    const pixels = new Float32Array(size * 4);
    emission.forEach((rgb, i) => {
      rgb.toArray(pixels, i * 4);
      pixels[i * 4 + 3] = 1;
    });
    texture = RawTexture.CreateRGBATexture(
      pixels,
      size,
      1,
      scene,
      false,
      false,
      Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      Constants.TEXTURETYPE_FLOAT,
    );
    report.paletteBytes = pixels.byteLength;
  }
  const active = new WeakSet<MultiMaterial>();
  let enabled = !texture || scene.texturesEnabled;
  // Re-evaluate after resolving template + palette + instance overrides.
  // Common hit tint changes all members equally and keeps the fast path.
  function configure(surfaces: CharacterSurfaces) {
    const { materials, multi } = surfaces;
    active.delete(multi);
    for (const [id, others] of pairs) {
      if (!emission[id]!.equals(materials[id]!.emissiveColor)) return;
      for (const other of others) {
        if (
          !compatible(materials[id]!, materials[other]!) ||
          !emission[other]!.equals(materials[other]!.emissiveColor)
        )
          return;
      }
    }
    for (const [id, slot] of slots) {
      const src = materials[id]!;
      let dest = materials[slot];
      if (!dest) {
        dest = createCharacterMaterial(src.name + ':palette', scene);
        dest.emissiveTexture = texture!;
        paletteEmission.add(dest);
        // The MultiMaterial and disposal owner share this array.
        materials.push(dest);
      }
      dest.diffuseColor.copyFrom(src.diffuseColor);
      dest.specularColor.copyFrom(src.specularColor);
      dest.useEmissiveAsIllumination = src.useEmissiveAsIllumination;
    }
    active.add(multi);
  }
  function refresh(mesh: Mesh) {
    const layout = layouts.get(mesh);
    if (!layout) return;
    const ranges =
      enabled && active.has(mesh.material as MultiMaterial) ? layout.compact : layout.original;
    if (mesh.subMeshes.length === ranges.length) return;
    mesh.releaseSubMeshes();
    for (const r of ranges) new SubMesh(r.material, 0, mesh.getTotalVertices(), r.start, r.count, mesh);
    mesh.synchronizeInstances();
  }
  function track(source: Mesh, mesh: Mesh) {
    const layout = layouts.get(source);
    if (!layout) return;
    // Babylon makeGeometryUnique expands normalized attributes to float.
    // Keep packed cohorts at two bytes per vertex as well.
    if (mesh.geometry !== source.geometry) {
      const uv = source.getVertexBuffer(VertexBuffer.UVKind)?.getData();
      if (uv instanceof Uint8Array) bindUV(mesh, uv);
    }
    layouts.set(mesh, layout);
    mesh.onDisposeObservable.addOnce(() => layouts.delete(mesh));
    refresh(mesh);
  }
  const refreshAll = () => layouts.forEach((_, mesh) => refresh(mesh));
  const observer =
    texture &&
    scene.onBeforeRenderObservable.add(() => {
      if (enabled === scene.texturesEnabled) return;
      enabled = scene.texturesEnabled;
      refreshAll();
    });
  function dispose() {
    if (observer) scene.onBeforeRenderObservable.remove(observer);
    texture?.dispose();
    layouts.clear();
  }
  let committed = false;
  try {
    configure(base);
    for (const mesh of layouts.keys()) {
      if (cooperative) yield;
      refresh(mesh);
    }
    committed = true;
    return { configure, track, refresh, refreshAll, dispose };
  } finally {
    if (!committed) dispose();
  }
}

export type CompactMaterials = ReturnType<typeof buildCompactMaterials> extends Generator<unknown, infer T> ? T : never;
