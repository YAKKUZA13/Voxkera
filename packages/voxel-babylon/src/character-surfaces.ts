import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { CompiledCharacterAsset } from '@voxkera/voxel-core';
import type { CharacterMaterialOverride, CharacterMaterialOverrides } from './character-types.js';
import { createCharacterMaterial } from './character-material.js';

type Palette = CompiledCharacterAsset['recipe']['palette'];
export interface CharacterSurfaces {
  readonly multi: MultiMaterial;
  readonly materials: StandardMaterial[];
  dispose(): void;
}
function snapshotEntry(value: CharacterMaterialOverride): CharacterMaterialOverride {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Material override must be an object');
  const result: Record<string, unknown> = {};
  for (const name of ['tint', 'emissive'] as const) if (value[name] !== undefined) {
    const rgb = value[name];
    if (!Array.isArray(rgb) || rgb.length !== 3 || !rgb.every(v => Number.isFinite(v) && v >= 0 && v <= 1)) throw new Error(`${name} must be an RGB tuple in [0,1]`);
    result[name] = [...rgb];
  }
  if (value.emissiveStrength !== undefined) {
    if (!Number.isFinite(value.emissiveStrength) || value.emissiveStrength < 0 || value.emissiveStrength > 16) throw new Error('emissiveStrength must be in [0,16]');
    result.emissiveStrength = value.emissiveStrength;
  }
  if (value.alpha !== undefined) {
    if (!Number.isFinite(value.alpha) || value.alpha < 0 || value.alpha > 1) throw new Error('alpha must be in [0,1]');
    result.alpha = value.alpha;
  }
  if (value.useEmissiveAsIllumination !== undefined) {
    if (typeof value.useEmissiveAsIllumination !== 'boolean') throw new Error('useEmissiveAsIllumination must be boolean');
    result.useEmissiveAsIllumination = value.useEmissiveAsIllumination;
  }
  return result;
}
/** Copies and validates the entire request before touching scene resources. */
export function snapshotCharacterOverrides(value: CharacterMaterialOverrides, palette: Palette): CharacterMaterialOverrides {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Material overrides must be an object');
  const all = value.all === undefined ? undefined : snapshotEntry(value.all);
  let entries: Record<string, CharacterMaterialOverride> | undefined;
  if (value.palette !== undefined) {
    if (!value.palette || typeof value.palette !== 'object' || Array.isArray(value.palette)) throw new Error('Palette overrides must be an object');
    const ids = new Set(palette.map(entry => entry.id));
    entries = Object.create(null) as Record<string, CharacterMaterialOverride>;
    for (const [id, entry] of Object.entries(value.palette)) {
      if (!ids.has(id)) throw new Error(`Unknown palette material '${id}'`);
      entries[id] = snapshotEntry(entry);
    }
  }
  return { all, palette: entries };
}
function merged(base: CharacterMaterialOverride | undefined, overlay: CharacterMaterialOverride | undefined): CharacterMaterialOverride {
  const value = { ...base, ...overlay };
  // A supplied emissive colour is useful even for an originally non-emissive surface.
  if (overlay?.emissive && overlay.emissiveStrength === undefined) value.emissiveStrength = 1;
  return value;
}
/** Resolution order: template all, template palette, instance all, instance palette. */
export function composeCharacterOverrides(base: CharacterMaterialOverrides, overlay: CharacterMaterialOverrides, palette: Palette): CharacterMaterialOverrides {
  return { palette: Object.fromEntries(palette.map(entry => [entry.id,
    merged(merged(merged(base.all, base.palette?.[entry.id]), overlay.all), overlay.palette?.[entry.id]),
  ])) };
}
export function applyCharacterSurfaces(surfaces: CharacterSurfaces, palette: Palette, overrides: CharacterMaterialOverrides): void {
  palette.forEach((entry, index) => applySurface(surfaces.materials[index]!, entry, overrides));
}
function applySurface(material: StandardMaterial, entry: Palette[number], overrides: CharacterMaterialOverrides) {
  const value = merged(overrides.all, overrides.palette?.[entry.id]);
  material.diffuseColor = Color3.FromArray(value.tint ?? [1, 1, 1]);
  material.specularColor = Color3.FromArray(entry.surface?.specular ?? [.04, .04, .04]);
  const strength = value.emissiveStrength ?? (value.emissive ? 1 : entry.surface?.emissiveStrength ?? 0);
  material.emissiveColor = Color3.FromArray(value.emissive ?? entry.surface?.emissive ?? [0, 0, 0]).scale(strength);
  material.useEmissiveAsIllumination = value.useEmissiveAsIllumination ?? true;
  material.alpha = value.alpha ?? 1;
}

export function* buildCharacterSurfaces(scene: Scene, name: string, palette: Palette,
  overrides: CharacterMaterialOverrides, cooperative: boolean): Generator<void, CharacterSurfaces> {
  const materials: StandardMaterial[] = [];
  const multi = new MultiMaterial(`${name}:surfaces`, scene);
  let disposed = false;
  const surfaces: CharacterSurfaces = {
    multi, materials,
    dispose() {
      if (disposed) return;
      disposed = true;
      multi.dispose(false, false, false);
      materials.forEach(material => material.dispose());
    },
  };
  let ready = false;
  try {
    for (const [index, entry] of palette.entries()) {
      const material = createCharacterMaterial(`${name}:surface:${index}`, scene);
      materials.push(material);
      applySurface(material, entry, overrides);
      if (cooperative) yield;
    }
    multi.subMaterials = materials;
    ready = true;
    return surfaces;
  } finally { if (!ready) surfaces.dispose(); }
}

export function createCharacterSurfaces(scene: Scene, name: string, palette: Palette, overrides: CharacterMaterialOverrides): CharacterSurfaces {
  const result = buildCharacterSurfaces(scene, name, palette, overrides, false).next();
  if (!result.done) throw new Error('Synchronous character surfaces yielded');
  return result.value;
}
