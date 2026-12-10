import type { Scene } from '@babylonjs/core/scene.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import type { RuntimePreparation } from './runtime-model-work.js';
import { computeGreedyGeometry, partitionVoxelMaterials, type CompiledCharacterAsset } from '@voxkera/voxel-core';
import { applyGreedyGeometry } from './voxel-geometry.js';
import { createCharacterRigHandle } from './character-rig-handle.js';
import { applyCharacterSurfaces, buildCharacterSurfaces, composeCharacterOverrides, createCharacterSurfaces, snapshotCharacterOverrides, type CharacterSurfaces } from './character-surfaces.js';
import type { CharacterBounds, CharacterGeometryMetadata, CharacterInstance, CharacterInstantiateOptions, CharacterTemplate, CharacterTemplateOptions, CharacterVector } from './character-types.js';

const vector = (values: number[]): CharacterVector => Object.freeze([...values]) as unknown as CharacterVector;
const bounds = (min: number[], max: number[]): CharacterBounds => Object.freeze({ min: vector(min), max: vector(max) });
const templateTiming = Symbol.for('@voxkera/voxel-babylon/character-template-timing');
type TemplateTiming = { cloneMs: number; meshingMs: number; partitionMs: number; submitMs: number };

type Rig = Parameters<typeof createCharacterRigHandle>[0] & Pick<CompiledCharacterAsset['recipe'], 'id' | 'palette'>;
const templateScenes = new WeakMap<CharacterTemplate, Scene>();
const footprints = new WeakMap<CharacterTemplate, CharacterTemplateFootprint>();
const stagedFactories = new WeakMap<CharacterTemplate,
  (options: CharacterInstantiateOptions) => Generator<void, CharacterInstance>>();
export const characterTemplateScene = (template: CharacterTemplate) => templateScenes.get(template);

export async function stageCharacterInstance(template: CharacterTemplate, options: CharacterInstantiateOptions = {},
  signal: AbortSignal, submit: (work: () => void) => void | Promise<void>) {
  const factory = stagedFactories.get(template);
  if (!factory) throw new TypeError('Expected a Voxkera character template');
  const steps = factory(options);
  let state: IteratorResult<void, CharacterInstance> | undefined;
  try {
    do {
      const wait = submit(() => { state = steps.next(); });
      if (wait) await wait;
      signal.throwIfAborted();
    } while (!state?.done);
    return state.value;
  } catch (error) {
    if (state?.done) state.value.dispose();
    else steps.return(undefined as never);
    throw error;
  }
}

export interface CharacterTemplateFootprint {
  readonly geometryBytes: number;
  readonly cpuComponents: number;
}

/** Counts template geometry buffers and retained CPU geometry components. */
export function getCharacterTemplateFootprint(template: CharacterTemplate): CharacterTemplateFootprint {
  const footprint = footprints.get(template);
  if (!footprint) throw new TypeError('Expected a Voxkera character template');
  return footprint;
}

/** Geometry/material owner. Closing spawning never invalidates live instances. */
export function createCharacterAssetTemplate(scene: Scene, input: CompiledCharacterAsset, options: CharacterTemplateOptions = {}): CharacterTemplate {
  const placement = characterPlacement(scene, options);
  const recordTiming = (scene.metadata as { [templateTiming]?: (timing: TemplateTiming) => void } | null)?.[templateTiming];
  const timing = recordTiming && { cloneMs: 0, meshingMs: 0, partitionMs: 0, submitMs: 0 };
  let step = timing ? performance.now() : 0;
  const { id, palette, clips, sockets } = input.recipe;
  const rig = structuredClone({
    id, palette, clips, sockets,
    parts: input.recipe.parts.map(({ id, parent, pivot }) => ({ id, parent, pivot })),
  });
  if (timing) timing.cloneMs = performance.now() - step;
  const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
  const partsWithGeometry: CompiledCharacterAsset['character']['root'][] = [];
  const walk = (part: CompiledCharacterAsset['character']['root']) => {
    for (const voxel of part.voxels) [voxel.x, voxel.y, voxel.z].forEach((v, axis) => {
      minimum[axis] = Math.min(minimum[axis]!, v - .5); maximum[axis] = Math.max(maximum[axis]!, v + .5);
    });
    if (part.voxels.length) partsWithGeometry.push(part);
    part.children.forEach(walk);
  };
  walk(input.character.root);
  if (![...minimum, ...maximum].every(Number.isFinite)) throw new Error('Character template requires occupied finite geometry');
  const builder = openTemplate(scene, rig, minimum, maximum, options, placement);
  try {
    for (const part of partsWithGeometry) {
      if (timing) step = performance.now();
      const geometry = computeGreedyGeometry(part.voxels, false);
      if (timing) { const now = performance.now(); timing.meshingMs += now - step; step = now; }
      const partition = partitionVoxelMaterials(geometry);
      if (timing) { const now = performance.now(); timing.partitionMs += now - step; step = now; }
      builder.add(part.name, partition.ranges, mesh => applyGreedyGeometry(mesh, { ...geometry, indices: partition.indices }),
        geometry.positions.length + geometry.normals.length + geometry.colors.length, partition.indices.length);
      if (timing) timing.submitMs += performance.now() - step;
    }
    if (timing) recordTiming?.(timing);
    return builder.finish();
  } catch (error) { builder.dispose(); throw error; }
}

function characterPlacement(scene: Scene, options: CharacterTemplateOptions) {
  if (scene.isDisposed) throw new Error('Character template requires a live scene');
  const normalization = options.normalization ?? (options.unitsPerVoxel === undefined ? 'height' : 'none');
  const origin = options.origin ?? 'center';
  if (!['height', 'none'].includes(normalization) || !['center', 'ground', 'source'].includes(origin)) throw new Error('Unknown character placement option');
  if (options.targetHeight !== undefined && options.unitsPerVoxel !== undefined) throw new Error('targetHeight and unitsPerVoxel are mutually exclusive');
  if (options.targetHeight !== undefined && normalization !== 'height') throw new Error('targetHeight requires height normalization');
  if (options.unitsPerVoxel !== undefined && normalization !== 'none') throw new Error('unitsPerVoxel requires no normalization');
  for (const value of [options.targetHeight, options.unitsPerVoxel]) if (value !== undefined && (!Number.isFinite(value) || value <= 0)) throw new Error('Character scale/height must be positive and finite');
  return { normalization, origin };
}

function openTemplate(scene: Scene, rig: Rig, minimum: number[], maximum: number[], options: CharacterTemplateOptions,
  { normalization, origin } = characterPlacement(scene, options)) {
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
  const overrides = snapshotCharacterOverrides(options.materials ?? {}, rig.palette);
  const surfaces = createCharacterSurfaces(scene, rig.id, rig.palette, overrides);
  const masters = new Map<string, Mesh>();
  const footprint = { geometryBytes: 0, cpuComponents: 0 };
  return {
    add(name: string, ranges: ReturnType<typeof partitionVoxelMaterials>['ranges'], upload: (mesh: Mesh) => void, vertices: number, indices: number) {
      const mesh = new Mesh(`character-template:${name}`, scene);
      masters.set(name, mesh);
      upload(mesh);
      footprint.geometryBytes += 4 * vertices + (mesh.geometry?.getIndexBuffer()?.is32Bits ? 4 : 2) * indices;
      footprint.cpuComponents += vertices + indices;
      mesh.useVertexColors = true; mesh.material = surfaces.multi; mesh.isPickable = false; mesh.setEnabled(false);
      mesh.releaseSubMeshes();
      for (const range of ranges) new SubMesh(range.material, 0, mesh.getTotalVertices(), range.indexStart, range.indexCount, mesh);
    },
    finish() {
      const template = ownCharacterTemplate(scene, rig, metadata, offset, masters, surfaces, overrides);
      footprints.set(template, Object.freeze(footprint));
      return template;
    },
    dispose() { masters.forEach(mesh => mesh.dispose(false, false)); surfaces.dispose(); },
  };
}

/** Internal sink for prepared packets. Every renderer operation shares the caller's publication budget. */
export async function publishPreparedCharacter(scene: Scene, source: RuntimePreparation,
  options: CharacterTemplateOptions, signal: AbortSignal, submit: (work: () => void) => void | Promise<void>) {
  let builder: ReturnType<typeof openTemplate> | undefined;
  try {
    for (const part of source.parts) {
      const pending = submit(() => {
        builder ??= openTemplate(scene, source.rig, source.minimum, source.maximum, options);
        builder.add(part.name, part.ranges, mesh => {
          const data = new VertexData();
          data.positions = part.positions; data.normals = part.normals; data.colors = part.colors; data.indices = part.indices;
          data.applyToMesh(mesh, false);
          mesh.hasVertexAlpha = false;
        }, part.positions.length + part.normals.length + part.colors.length, part.indices.length);
      });
      if (pending) await pending;
    }
    signal.throwIfAborted();
    if (!builder) throw new Error('Character template requires occupied finite geometry');
    let template!: CharacterTemplate;
    const pending = submit(() => { template = builder!.finish(); });
    if (pending) await pending;
    return template;
  } catch (error) { builder?.dispose(); throw error; }
}

// Keep the runtime closure outside the compiler/upload frame. Only rig metadata and Babylon owners cross this boundary.
function ownCharacterTemplate(scene: Scene, rig: Rig, metadata: CharacterGeometryMetadata,
  offset: number[], masters: Map<string, Mesh>, surfaces: CharacterSurfaces,
  sharedOverrides: import('./character-types.js').CharacterMaterialOverrides): CharacterTemplate {
  const paletteIds = Object.freeze(rig.palette.map(entry => entry.id));
  const definitions = new Map(rig.parts.map(part => [part.id, part]));
  const geometryCount = masters.size;
  let references = 0, closed = false, released = false;
  const release = () => {
    if (!closed || references || released) return;
    released = true; masters.forEach(mesh => mesh.dispose(false, false)); masters.clear(); surfaces.dispose();
  };
  const close = () => { closed = true; release(); };
  const observer = scene.onDisposeObservable.addOnce(close);
  const isOpaque = () => surfaces.multi.subMaterials.every(material => material?.alpha === 1);
  let sharedNativeReferences = 0;
  function* buildInstance(instanceOptions: CharacterInstantiateOptions, instanced: boolean, staged: boolean):
    Generator<void, { handle: CharacterInstance; renderMeshes: AbstractMesh[] }> {
      if (closed || scene.isDisposed) throw new Error('Character template has been disposed');
      const overrides = instanceOptions.materials === undefined ? undefined : snapshotCharacterOverrides(instanceOptions.materials, rig.palette);
      let owned: CharacterSurfaces | undefined;
      const visuals: Mesh[] = [];
      const renderMeshes: AbstractMesh[] = [];
      const root = new TransformNode(`${rig.id}:instance`, scene);
      if (staged) root.setEnabled(false);
      references++;
      if (instanced) sharedNativeReferences++;
      root.onDisposeObservable.addOnce(() => {
        if (instanced) sharedNativeReferences--;
        owned?.dispose(); owned = undefined;
        references--; release();
      });
      let completed = false;
      try {
        const norm = new TransformNode(`${rig.id}:normalized`, scene); norm.parent = root;
        norm.scaling.setAll(metadata.unitsPerVoxel); norm.position.set(...offset as [number, number, number]);
        const parts = new Map<string, TransformNode>();
        for (const definition of rig.parts) {
          const node = new TransformNode(definition.id, scene); node.parent = norm; parts.set(definition.id, node);
          const master = masters.get(definition.id);
          if (master) {
            const name = `${definition.id}:visual`;
            let mesh: AbstractMesh;
            if (instanced) {
              mesh = master.createInstance(name);
              mesh.parent = node;
            } else {
              const clone = master.clone(name, node, true)!;
              visuals.push(clone);
              mesh = clone;
            }
            renderMeshes.push(mesh);
            mesh.setEnabled(true); mesh.position.set(...definition.pivot.map(v => -v) as [number, number, number]);
            mesh.isPickable = false;
          }
          if (staged) yield;
        }
        for (const definition of rig.parts) {
          const parent = definition.parent ? definitions.get(definition.parent) : undefined, node = parts.get(definition.id)!;
          node.parent = parent ? parts.get(parent.id)! : norm;
          node.position.set(...definition.pivot.map((v, i) => v - (parent?.pivot[i] ?? 0)) as [number, number, number]);
          if (staged) yield;
        }
        const clearMaterialOverrides = () => {
          visuals.forEach(mesh => { mesh.material = surfaces.multi; }); owned?.dispose(); owned = undefined;
        };
        const setMaterialOverrides = (value: import('./character-types.js').CharacterMaterialOverrides) => {
          const next = snapshotCharacterOverrides(value, rig.palette);
          const combined = composeCharacterOverrides(sharedOverrides, next, rig.palette);
          if (owned) { applyCharacterSurfaces(owned, rig.palette, combined); return; }
          const replacement = createCharacterSurfaces(scene, `${rig.id}:instance`, rig.palette, combined);
          visuals.forEach(mesh => { mesh.material = replacement.multi; });
          owned = replacement;
        };
        if (overrides && staged) {
          const combined = composeCharacterOverrides(sharedOverrides, overrides, rig.palette);
          owned = yield* buildCharacterSurfaces(scene, `${rig.id}:instance`, rig.palette, combined, true);
          for (const mesh of visuals) { mesh.material = owned.multi; yield; }
        } else if (overrides) setMaterialOverrides(overrides);
        const handle = createCharacterRigHandle(rig, root, parts, metadata, { setMaterialOverrides, clearMaterialOverrides }, () => {});
        completed = true;
        return { handle, renderMeshes };
      } finally { if (!completed) root.dispose(false, false); }
  }
  function spawn(instanceOptions: CharacterInstantiateOptions, instanced: boolean) {
    const result = buildInstance(instanceOptions, instanced, false).next();
    if (!result.done) throw new Error('Synchronous character construction yielded');
    return result.value;
  }
  const template: CharacterTemplate = {
    metadata, paletteIds,
    get liveInstances() { return references; },
    get geometryCount() { return geometryCount; },
    setMaterialOverrides(overrides) {
      if (closed || scene.isDisposed) throw new Error('Character template has been disposed');
      const next = snapshotCharacterOverrides(overrides, rig.palette);
      if (sharedNativeReferences && rig.palette.some(({ id }) =>
        (next.palette?.[id]?.alpha ?? next.all?.alpha ?? 1) !== 1)) {
        throw new Error('Dispose native character instances before enabling transparency on their shared material');
      }
      applyCharacterSurfaces(surfaces, rig.palette, next); sharedOverrides = next;
    },
    instantiate(options = {}) { return spawn(options, false).handle; },
    instantiateShared() {
      const instanced = Boolean(scene.getEngine().getCaps().instancedArrays) && isOpaque();
      const { handle, renderMeshes } = spawn({}, instanced);
      const { setMaterialOverrides: _set, clearMaterialOverrides: _clear, ...shared } = handle;
      return { ...shared, meshes: Object.freeze(renderMeshes), instanced };
    },
    dispose() { scene.onDisposeObservable.remove(observer); close(); },
  };
  templateScenes.set(template, scene);
  stagedFactories.set(template, function* (options) { return (yield* buildInstance(options, false, true)).handle; });
  return template;
}
