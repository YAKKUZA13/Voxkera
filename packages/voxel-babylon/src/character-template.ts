import type { Scene } from '@babylonjs/core/scene.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { computeGreedyGeometry, partitionVoxelMaterials, type CompiledCharacterAsset } from '@voxkera/voxel-core';
import { applyGreedyGeometry } from './voxel-geometry.js';
import { createCharacterRigHandle } from './character-rig-handle.js';
import { applyCharacterSurfaces, composeCharacterOverrides, createCharacterSurfaces, snapshotCharacterOverrides, type CharacterSurfaces } from './character-surfaces.js';
import type { CharacterBounds, CharacterGeometryMetadata, CharacterTemplate, CharacterTemplateOptions, CharacterVector } from './character-types.js';

const vector = (values: number[]): CharacterVector => Object.freeze([...values]) as unknown as CharacterVector;
const bounds = (min: number[], max: number[]): CharacterBounds => Object.freeze({ min: vector(min), max: vector(max) });
const templateTiming = Symbol.for('@voxkera/voxel-babylon/character-template-timing');
type TemplateTiming = { cloneMs: number; meshingMs: number; partitionMs: number; submitMs: number };

/** Geometry/material owner. Closing spawning never invalidates live instances. */
export function createCharacterAssetTemplate(scene: Scene, input: CompiledCharacterAsset, options: CharacterTemplateOptions = {}): CharacterTemplate {
  if (scene.isDisposed) throw new Error('Character template requires a live scene');
  const normalization = options.normalization ?? (options.unitsPerVoxel === undefined ? 'height' : 'none');
  const origin = options.origin ?? 'center';
  if (!['height', 'none'].includes(normalization) || !['center', 'ground', 'source'].includes(origin)) throw new Error('Unknown character placement option');
  if (options.targetHeight !== undefined && options.unitsPerVoxel !== undefined) throw new Error('targetHeight and unitsPerVoxel are mutually exclusive');
  if (options.targetHeight !== undefined && normalization !== 'height') throw new Error('targetHeight requires height normalization');
  if (options.unitsPerVoxel !== undefined && normalization !== 'none') throw new Error('unitsPerVoxel requires no normalization');
  for (const value of [options.targetHeight, options.unitsPerVoxel]) if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new Error('Character scale/height must be positive and finite');
  const recordTiming = (scene.metadata as { [templateTiming]?: (timing: TemplateTiming) => void } | null)?.[templateTiming];
  const timing = recordTiming && { cloneMs: 0, meshingMs: 0, partitionMs: 0, submitMs: 0 };
  let step = timing ? performance.now() : 0;
  const asset = structuredClone(input);
  if (timing) timing.cloneMs = performance.now() - step;
  const paletteIds = Object.freeze(asset.recipe.palette.map(entry => entry.id));
  let sharedOverrides = snapshotCharacterOverrides(options.materials ?? {}, asset.recipe.palette);
  const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
  const definitions = new Map(asset.recipe.parts.map(part => [part.id, part]));
  const partsWithGeometry: CompiledCharacterAsset['character']['root'][] = [];
  const walk = (part: CompiledCharacterAsset['character']['root']) => {
    for (const voxel of part.voxels) [voxel.x, voxel.y, voxel.z].forEach((v, axis) => {
      minimum[axis] = Math.min(minimum[axis]!, v - .5); maximum[axis] = Math.max(maximum[axis]!, v + .5);
    });
    if (part.voxels.length) partsWithGeometry.push(part);
    part.children.forEach(walk);
  };
  walk(asset.character.root);
  if (![...minimum, ...maximum].every(Number.isFinite)) throw new Error('Character template requires occupied finite geometry');
  const sourceSize = maximum.map((v, axis) => v - minimum[axis]!);
  const scale = normalization === 'height' ? (options.targetHeight ?? 1) / Math.max(1, sourceSize[1]!) : options.unitsPerVoxel ?? 1;
  const anchor = origin === 'source' ? [0, 0, 0] : minimum.map((v, axis) => axis === 1 && origin === 'ground' ? v : (v + maximum[axis]!) / 2);
  const offset = anchor.map(v => -v * scale);
  const localMin = minimum.map((v, axis) => v * scale + offset[axis]!);
  const localMax = maximum.map((v, axis) => v * scale + offset[axis]!);
  if (![scale, ...offset, ...localMin, ...localMax].every(Number.isFinite)) throw new Error('Character placement exceeds finite coordinates');
  const metadata: CharacterGeometryMetadata = Object.freeze({
    sourceBounds: bounds(minimum, maximum), localBounds: bounds(localMin, localMax),
    size: vector(sourceSize.map(v => v * scale)),
    ground: vector([(localMin[0]! + localMax[0]!) / 2, localMin[1]!, (localMin[2]! + localMax[2]!) / 2]),
    unitsPerVoxel: scale,
  });
  const surfaces = createCharacterSurfaces(scene, asset.recipe.id, asset.recipe.palette, sharedOverrides);
  const masters = new Map<string, Mesh>();
  try {
    for (const part of partsWithGeometry) {
      if (timing) step = performance.now();
      const geometry = computeGreedyGeometry(part.voxels, false);
      if (timing) { const now = performance.now(); timing.meshingMs += now - step; step = now; }
      const partition = partitionVoxelMaterials(geometry);
      if (timing) { const now = performance.now(); timing.partitionMs += now - step; step = now; }
      const mesh = new Mesh(`character-template:${part.name}`, scene);
      masters.set(part.name, mesh);
      applyGreedyGeometry(mesh, { ...geometry, indices: partition.indices });
      mesh.useVertexColors = true; mesh.material = surfaces.multi; mesh.isPickable = false; mesh.setEnabled(false);
      mesh.releaseSubMeshes();
      for (const range of partition.ranges) new SubMesh(range.material, 0, mesh.getTotalVertices(), range.indexStart, range.indexCount, mesh);
      if (timing) timing.submitMs += performance.now() - step;
    }
  } catch (error) { masters.forEach(mesh => mesh.dispose(false, false)); surfaces.dispose(); throw error; }
  let references = 0, closed = false, released = false;
  const release = () => {
    if (!closed || references || released) return;
    released = true; masters.forEach(mesh => mesh.dispose(false, false)); surfaces.dispose();
  };
  const close = () => { closed = true; release(); };
  const observer = scene.onDisposeObservable.addOnce(close);
  if (timing) recordTiming?.(timing);
  return {
    metadata, paletteIds,
    get liveInstances() { return references; },
    get geometryCount() { return masters.size; },
    setMaterialOverrides(overrides) {
      if (closed || scene.isDisposed) throw new Error('Character template has been disposed');
      const next = snapshotCharacterOverrides(overrides, asset.recipe.palette);
      applyCharacterSurfaces(surfaces, asset.recipe.palette, next); sharedOverrides = next;
    },
    instantiate(instanceOptions = {}) {
      if (closed || scene.isDisposed) throw new Error('Character template has been disposed');
      const overrides = instanceOptions.materials === undefined ? undefined : snapshotCharacterOverrides(instanceOptions.materials, asset.recipe.palette);
      let owned: CharacterSurfaces | undefined;
      const visuals: Mesh[] = [];
      const root = new TransformNode(`${asset.recipe.id}:instance`, scene);
      let counted = false;
      try {
        const norm = new TransformNode(`${asset.recipe.id}:normalized`, scene); norm.parent = root;
        norm.scaling.setAll(scale); norm.position.set(...offset as [number, number, number]);
        const parts = new Map<string, TransformNode>();
        for (const definition of asset.recipe.parts) {
          const node = new TransformNode(definition.id, scene); node.parent = norm; parts.set(definition.id, node);
          const master = masters.get(definition.id);
          if (master) {
            const mesh = master.clone(`${definition.id}:visual`, node, true)!; visuals.push(mesh);
            mesh.setEnabled(true); mesh.position.set(...definition.pivot.map(v => -v) as [number, number, number]);
            mesh.isPickable = false;
          }
        }
        for (const definition of asset.recipe.parts) {
          const parent = definition.parent ? definitions.get(definition.parent) : undefined, node = parts.get(definition.id)!;
          node.parent = parent ? parts.get(parent.id)! : norm;
          node.position.set(...definition.pivot.map((v, i) => v - (parent?.pivot[i] ?? 0)) as [number, number, number]);
        }
        const clearMaterialOverrides = () => {
          visuals.forEach(mesh => { mesh.material = surfaces.multi; }); owned?.dispose(); owned = undefined;
        };
        const setMaterialOverrides = (value: import('./character-types.js').CharacterMaterialOverrides) => {
          const next = snapshotCharacterOverrides(value, asset.recipe.palette);
          const combined = composeCharacterOverrides(sharedOverrides, next, asset.recipe.palette);
          if (owned) { applyCharacterSurfaces(owned, asset.recipe.palette, combined); return; }
          const replacement = createCharacterSurfaces(scene, `${asset.recipe.id}:instance`, asset.recipe.palette, combined);
          visuals.forEach(mesh => { mesh.material = replacement.multi; });
          owned = replacement;
        };
        if (overrides) setMaterialOverrides(overrides);
        references++; counted = true;
        return createCharacterRigHandle(asset, root, parts, metadata, { setMaterialOverrides, clearMaterialOverrides }, () => {
          owned?.dispose(); owned = undefined; references--; release();
        });
      } catch (error) {
        root.dispose(false, false); owned?.dispose();
        if (counted) { references--; release(); }
        throw error;
      }
    },
    dispose() { scene.onDisposeObservable.remove(observer); close(); },
  };
}
