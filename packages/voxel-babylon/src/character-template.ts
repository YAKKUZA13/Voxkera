import { bindLod, type LodPair } from './character-lod-view.js';
import { createLodPlan, lodKey, type LodPlan, type CharacterLodOptions, type CharacterLodTemplate, type CharacterLodReport } from './character-lod.js';
import { buildCompactMaterials, type CompactMaterials } from './compact-materials.js';
import { rigidPlan, requireOpaque, type RigidCharacterReport } from './rigid-character.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { RuntimePreparation } from './runtime-model-work.js';
import { computeGreedyGeometry, partitionVoxelMaterials, type CompiledCharacterAsset } from '@voxkera/voxel-core';
import { applyGreedyGeometry } from './voxel-geometry.js';
import { createCharacterRigHandle } from './character-rig-handle.js';
import { openPackedCharacterBatch, registerPackedCharacterBatch, type PackedCharacterBatch } from './packed-character-batch.js';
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
  return buildTemplate(scene, input, options);
}

/** Opt-in opaque template. Listed leaves may lose their independent transform
 * and picking identity. Only declare parts never moved by external poses. */
export function createRigidCharacterTemplate(scene: Scene, input: CompiledCharacterAsset,
  rigidLeaves: readonly string[], options: CharacterTemplateOptions & { compactMaterials?: boolean } = {}):
  { template: CharacterTemplate; report: RigidCharacterReport } {
  let plan = rigidPlan(input, rigidLeaves);
  if (options.compactMaterials) {
    const { all, palette } = snapshotCharacterOverrides(options.materials ?? {}, input.recipe.palette);
    if ((all?.alpha ?? 1) !== 1 || Object.values(palette ?? {}).some(v => (v.alpha ?? 1) !== 1)) {
      plan = rigidPlan(input, []);
      for (const part of rigidLeaves) plan.report.skipped.push({ part, reason: 'transparent' });
    }
    plan.report.materials = { originalRanges: 0, compactRanges: 0, uvBytes: 0, paletteBytes: 0 };
  }
  return { template: buildTemplate(scene, input, options, plan), report: plan.report };
}

/** Prepare all LODs once. Uses a single rig and retains the original mesh for close views. */
export function createCharacterLodTemplate(scene: Scene, input: CompiledCharacterAsset, options: CharacterLodOptions = {}):
  { template: CharacterLodTemplate; report: CharacterLodReport } {
  const lod = createLodPlan(options);
  const plan = rigidPlan(input, []);
  if (options.compactMaterials) plan.report.materials = { originalRanges: 0, compactRanges: 0, uvBytes: 0, paletteBytes: 0 };
  const template = buildTemplate(scene, input, options, plan, lod) as CharacterLodTemplate;
  return { template, report: lod.finish(plan.report.materials?.paletteBytes ?? 0) };
}

function buildTemplate(scene: Scene, input: CompiledCharacterAsset, options: CharacterTemplateOptions,
  plan?: ReturnType<typeof rigidPlan>, lod?: LodPlan): CharacterTemplate {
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
  const sourceParts: CompiledCharacterAsset['character']['root'][] = [];
  const walk = (part: CompiledCharacterAsset['character']['root']) => {
    for (const voxel of part.voxels) [voxel.x, voxel.y, voxel.z].forEach((v, axis) => {
      minimum[axis] = Math.min(minimum[axis]!, v - .5); maximum[axis] = Math.max(maximum[axis]!, v + .5);
    });
    if (plan || part.voxels.length) sourceParts.push(part);
    part.children.forEach(walk);
  };
  walk(input.character.root);
  if (![...minimum, ...maximum].every(Number.isFinite)) throw new Error('Character template requires occupied finite geometry');
  const builder = openTemplate(scene, rig, minimum, maximum, options, placement);
  try {
    for (const part of sourceParts) {
      if (timing) step = performance.now();
      const geometry = plan ? plan.geometry(part) : computeGreedyGeometry(part.voxels, false);
      if (!geometry) continue;
      if (timing) { const now = performance.now(); timing.meshingMs += now - step; step = now; }
      const partition = partitionVoxelMaterials(geometry);
      if (timing) { const now = performance.now(); timing.partitionMs += now - step; step = now; }
      builder.add(part.name, partition.ranges, mesh => applyGreedyGeometry(mesh, { ...geometry, indices: partition.indices }),
        geometry.positions.length + geometry.normals.length + geometry.colors.length, partition.indices.length);
      const reduced = lod?.prepare(part, geometry);
      if (reduced) {
        const packed = partitionVoxelMaterials(reduced);
        builder.add(lodKey(part.name), packed.ranges, mesh => applyGreedyGeometry(mesh, { ...reduced, indices: packed.indices }),
          reduced.positions.length + reduced.normals.length + reduced.colors.length, packed.indices.length);
      }
      if (timing) timing.submitMs += performance.now() - step;
    }
    if (timing) recordTiming?.(timing);
    if (plan?.removed.size) {
      // Keep logical transform nodes. External animators submit dense poses,
      // including identity entries for rigid leaves without keyframes.
      requireOpaque(options.materials ?? {});
    }
    return builder.finish(Boolean(plan?.removed.size), plan?.report.materials, lod);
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
  function beginPart(name: string) {
    const mesh = new Mesh(`character-template:${name}`, scene);
    masters.set(name, mesh);
    mesh.isPickable = false;
    mesh.setEnabled(false);
    return mesh;
  }
  function finishAttributes(mesh: Mesh, vertices: number, indices: number) {
    footprint.geometryBytes += 4 * vertices + (mesh.geometry?.getIndexBuffer()?.is32Bits ? 4 : 2) * indices;
    footprint.cpuComponents += vertices + indices;
    mesh.useVertexColors = true;
    mesh.material = surfaces.multi;
    mesh.releaseSubMeshes();
  }
  function addRange(mesh: Mesh, range: ReturnType<typeof partitionVoxelMaterials>['ranges'][number]) {
    new SubMesh(range.material, 0, mesh.getTotalVertices(), range.indexStart, range.indexCount, mesh);
  }
  function* finishSteps(cooperative: boolean, opaqueOnly = false, report?: RigidCharacterReport['materials'], lod?: LodPlan) {
    const compact = report && (yield* buildCompactMaterials(scene, masters.values(), surfaces, report, cooperative));
    if (report) {
      footprint.geometryBytes += report.uvBytes;
      footprint.cpuComponents += report.uvBytes; // UNORM8
    }
    const template = ownCharacterTemplate(scene, rig, metadata, offset, masters, surfaces, overrides, opaqueOnly, compact, lod);
    footprints.set(template, Object.freeze(footprint));
    return template;
  }
  return {
    beginPart, finishAttributes, addRange,
    add(name: string, ranges: ReturnType<typeof partitionVoxelMaterials>['ranges'], upload: (mesh: Mesh) => void, vertices: number, indices: number) {
      const mesh = beginPart(name);
      upload(mesh);
      finishAttributes(mesh, vertices, indices);
      for (const range of ranges) addRange(mesh, range);
    },
    finishSteps,
    finish(opaqueOnly = false, report?: RigidCharacterReport['materials'], lod?: LodPlan) {
      const result = finishSteps(false, opaqueOnly, report, lod).next();
      if (!result.done) throw new Error('Synchronous template finalization yielded');
      return result.value;
    },
    dispose() { masters.forEach(mesh => mesh.dispose(false, false)); surfaces.dispose(); },
  };
}

/** Internal sink for prepared packets. Every renderer operation shares the caller's publication budget. */
export async function publishPreparedCharacter(scene: Scene, source: RuntimePreparation,
  options: CharacterLodOptions, signal: AbortSignal, submit: (work: () => void) => void | Promise<void>) {
  let builder: ReturnType<typeof openTemplate> | undefined;
  try {
    for (const part of source.parts) {
      let mesh!: Mesh;
      const pending = submit(() => {
        builder ??= openTemplate(scene, source.rig, source.minimum, source.maximum, options);
        mesh = builder.beginPart(part.name);
      });
      if (pending) await pending;
      const attributes = [
        [VertexBuffer.PositionKind, 'positions'],
        [VertexBuffer.NormalKind, 'normals'],
        [VertexBuffer.ColorKind, 'colors'],
      ] as const;
      for (const [kind, attribute] of attributes) {
        const upload = submit(() => { mesh.setVerticesData(kind, part[attribute], false); });
        if (upload) await upload;
      }
      const topology = submit(() => {
        mesh.setIndices(part.indices, null, false);
        mesh.hasVertexAlpha = false;
        builder!.finishAttributes(mesh, part.positions.length + part.normals.length + part.colors.length, part.indices.length);
      });
      if (topology) await topology;
      for (const range of part.ranges) {
        const submission = submit(() => builder!.addRange(mesh, range));
        if (submission) await submission;
      }
    }
    signal.throwIfAborted();
    if (!builder) throw new Error('Character template requires occupied finite geometry');
    const lod = source.lod && createLodPlan(options);
    if (lod) for (const { part, level } of source.lod!.switches) lod.switches.set(part, level);
    const opaque = Boolean(source.rigid?.merged.length);
    if (opaque) requireOpaque(options.materials ?? {});
    const ranges = options.compactMaterials ? { originalRanges: 0, compactRanges: 0, uvBytes: 0, paletteBytes: 0 } : undefined;
    const steps = builder.finishSteps(true, opaque, ranges, lod);
    let state: IteratorResult<void, CharacterTemplate> | undefined;
    try {
      do {
        const pending = submit(() => { state = steps.next(); });
        if (pending) await pending;
      } while (!state?.done);
      if (ranges && source.rigid) source.rigid.materials = ranges;
      if (ranges && source.lod) source.lod = { ...source.lod, paletteBytes: ranges.paletteBytes };
      return state.value;
    } finally {
      if (!state?.done) steps.return(undefined as never);
    }
  } catch (error) { builder?.dispose(); throw error; }
}

// Keep the runtime closure outside the compiler/upload frame. Only rig metadata and Babylon owners cross this boundary.
function ownCharacterTemplate(scene: Scene, rig: Rig, metadata: CharacterGeometryMetadata,
  offset: number[], masters: Map<string, Mesh>, surfaces: CharacterSurfaces,
  sharedOverrides: import('./character-types.js').CharacterMaterialOverrides, opaqueOnly: boolean,
  compact?: CompactMaterials, lod?: LodPlan): CharacterTemplate {
  const paletteIds = Object.freeze(rig.palette.map(entry => entry.id));
  const definitions = new Map(rig.parts.map(part => [part.id, part]));
  const geometryCount = masters.size;
  const batches = new Set<PackedCharacterBatch>();
  let references = 0, closed = false, released = false;
  const release = () => {
    if (!closed || references || batches.size || released) return;
    released = true; compact?.dispose(); masters.forEach(mesh => mesh.dispose(false, false)); masters.clear(); surfaces.dispose();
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
      const pairs: LodPair[] | undefined = lod && [];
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
        function visual(master: Mesh, node: TransformNode, definition: Rig['parts'][number], full: boolean) {
          const name = definition.id + (full ? ':visual' : ':lod');
          let mesh: AbstractMesh;
          if (instanced) {
            mesh = master.createInstance(name);
            mesh.parent = node;
          } else {
            const clone = master.clone(name, node, true)!;
            visuals.push(clone);
            compact?.track(master, clone);
            mesh = clone;
          }
          renderMeshes.push(mesh);
          mesh.setEnabled(full);
          mesh.position.set(...definition.pivot.map(v => -v) as [number, number, number]);
          mesh.isPickable = false;
          return mesh;
        }
        const parts = new Map<string, TransformNode>();
        for (const definition of rig.parts) {
          const node = new TransformNode(definition.id, scene); node.parent = norm; parts.set(definition.id, node);
          const master = masters.get(definition.id);
          if (master) {
            const full = visual(master, node, definition, true);
            const at = lod?.switches.get(definition.id);
            if (at && pairs) {
              const reduced = visual(masters.get(lodKey(definition.id))!, node, definition, false);
              pairs.push({ full, reduced, at });
            }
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
          visuals.forEach(mesh => { mesh.material = surfaces.multi; compact?.refresh(mesh); }); owned?.dispose(); owned = undefined;
        };
        const setMaterialOverrides = (value: import('./character-types.js').CharacterMaterialOverrides) => {
          const next = snapshotCharacterOverrides(value, rig.palette);
          if (opaqueOnly) requireOpaque(next);
          const combined = composeCharacterOverrides(sharedOverrides, next, rig.palette);
          if (owned) {
            applyCharacterSurfaces(owned, rig.palette, combined);
            if (compact) { compact.configure(owned); visuals.forEach(compact.refresh); }
            return;
          }
          const replacement = createCharacterSurfaces(scene, `${rig.id}:instance`, rig.palette, combined);
          owned = replacement;
          compact?.configure(replacement);
          visuals.forEach(mesh => { mesh.material = replacement.multi; compact?.refresh(mesh); });
        };
        if (overrides && staged) {
          if (opaqueOnly) requireOpaque(overrides);
          const combined = composeCharacterOverrides(sharedOverrides, overrides, rig.palette);
          owned = yield* buildCharacterSurfaces(scene, `${rig.id}:instance`, rig.palette, combined, true);
          compact?.configure(owned);
          for (const mesh of visuals) { mesh.material = owned.multi; compact?.refresh(mesh); yield; }
        } else if (overrides) setMaterialOverrides(overrides);
        const handle = createCharacterRigHandle(rig, root, parts, metadata, { setMaterialOverrides, clearMaterialOverrides }, () => {});
        if (lod && pairs) bindLod(handle, pairs, lod);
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
    get liveInstances() {
      let total = references;
      for (const batch of batches) total += batch.liveCount;
      return total;
    },
    get geometryCount() { return geometryCount; },
    setMaterialOverrides(overrides) {
      if (closed || scene.isDisposed) throw new Error('Character template has been disposed');
      const next = snapshotCharacterOverrides(overrides, rig.palette);
      if (opaqueOnly) requireOpaque(next);
      if ((sharedNativeReferences || batches.size) && rig.palette.some(({ id }) =>
        (next.palette?.[id]?.alpha ?? next.all?.alpha ?? 1) !== 1)) {
        throw new Error('Dispose native character instances before enabling transparency on their shared material');
      }
      applyCharacterSurfaces(surfaces, rig.palette, next); sharedOverrides = next;
      if (compact) { compact.configure(surfaces); compact.refreshAll(); }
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
  registerPackedCharacterBatch(template, options => {
    const { capacity, highlight } = options;
    if (closed || scene.isDisposed) throw new Error('Character template has been disposed');
    if (!scene.getEngine().getCaps().instancedArrays || !isOpaque()) return;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity * rig.parts.length > 1_000_000) {
      throw new RangeError('Packed pose capacity exceeds the supported part slots');
    }
    const cohorts: { material: typeof surfaces.multi; dispose?(): void }[] = [{ material: surfaces.multi }];
    if (highlight) {
      const overrides = composeCharacterOverrides(sharedOverrides, snapshotCharacterOverrides(highlight, rig.palette), rig.palette);
      if (opaqueOnly) requireOpaque(overrides);
      const owned = createCharacterSurfaces(scene, `${rig.id}:packed-highlight`, rig.palette, overrides);
      compact?.configure(owned);
      cohorts.push({ material: owned.multi, dispose: () => owned.dispose() });
    }
    const batch = openPackedCharacterBatch(scene, rig, masters, metadata.unitsPerVoxel, offset,
      options, cohorts, () => { batches.delete(batch); release(); }, compact?.track, lod && { plan: lod, metadata });
    batches.add(batch);
    return batch;
  });
  stagedFactories.set(template, function* (options) { return (yield* buildInstance(options, false, true)).handle; });
  return template;
}
