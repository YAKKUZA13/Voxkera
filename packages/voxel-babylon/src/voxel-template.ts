import type { Scene } from '@babylonjs/core/scene.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { computeGreedyGeometry, type RGB, type Voxel, type VoxelMeshOptions } from '@voxkera/voxel-core';
import { applyGreedyGeometry, normalizeMesh } from './voxel-geometry.js';

export interface VoxelMeshTemplateOptions extends VoxelMeshOptions {
  /** Multiplies baked vertex colors. Defaults to white. */
  tint?: RGB;
  /** Input record ceiling, including duplicate cells. Default 100,000. */
  maxVoxels?: number;
  /** Occupied AABB volume ceiling, bounding dense greedy work. Default 1,000,000. */
  maxMeshingCells?: number;
}

export interface VoxelMeshInstantiateOptions {
  name?: string;
  parent?: TransformNode;
  position?: readonly [number, number, number];
  /** Euler radians, matching Babylon mesh.rotation. */
  rotation?: readonly [number, number, number];
  scale?: number | readonly [number, number, number];
}

export interface VoxelMeshInstance {
  readonly mesh: Mesh;
  readonly disposed: boolean;
  /** Idempotent. Mesh geometry and material remain shared with the template. */
  dispose(): void;
}

export interface VoxelMeshTemplate {
  readonly liveInstances: number;
  readonly geometryCount: number;
  readonly voxelCount: number;
  /** Closing prevents new instances; live instances retain their resources. */
  readonly disposed: boolean;
  instantiate(options?: VoxelMeshInstantiateOptions): VoxelMeshInstance;
  dispose(): void;
}

const MAX_INPUT_VOXELS = 1_000_000;
const MAX_MESHING_CELLS = 16_000_000;
const MAX_CELL_COORDINATE = 1_000_000;

function triple(value: readonly number[], name: string, color = false): void {
  if (value.length !== 3 || !value.every(n => Number.isFinite(n) && (!color || n >= 0 && n <= 1))) {
    throw new Error(`${name} must be a finite ${color ? 'RGB triple in [0, 1]' : 'triple'}`);
  }
}

function limit(value: number, name: string, maximum: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(`${name} must be an integer in [1, ${maximum}]`);
  }
}

/**
 * Static, greedy-meshed voxel family with explicit shared-resource ownership.
 * normalize defaults to the legacy height-1, centred-at-y=0 convention; false
 * preserves voxel coordinates. Empty input creates empty meshes, never a box.
 * Only greedy meshing is supported. Per-voxel colors are retained; surface
 * material labels do not select different StandardMaterials in this API. Cell
 * coordinates are integers in [-1,000,000, 1,000,000], preserving half-cell
 * boundaries in renderer float buffers and safe progress of meshing loops.
 */
export function createVoxelMeshTemplate(scene: Scene, voxels: readonly Voxel[], options: VoxelMeshTemplateOptions): VoxelMeshTemplate {
  if (scene.isDisposed) throw new Error('Cannot create a voxel template in a disposed scene');
  if (!options || typeof options.name !== 'string' || !options.name.length) throw new Error('Voxel template name is required');
  if (options.meshing !== undefined && options.meshing !== 'greedy') throw new Error('Voxel templates support greedy meshing only');
  for (const name of ['normalize', 'matte', 'flat'] as const) {
    if (options[name] !== undefined && typeof options[name] !== 'boolean') throw new Error(`${name} must be boolean`);
  }
  const maxVoxels = options.maxVoxels ?? 100_000;
  const maxMeshingCells = options.maxMeshingCells ?? 1_000_000;
  limit(maxVoxels, 'maxVoxels', MAX_INPUT_VOXELS);
  limit(maxMeshingCells, 'maxMeshingCells', MAX_MESHING_CELLS);
  if (!Array.isArray(voxels) || voxels.length > maxVoxels) throw new Error('Voxel template input exceeds maxVoxels');
  if (options.tint) triple(options.tint, 'tint', true);
  if (options.emissive) triple(options.emissive, 'emissive', true);
  if (!Number.isFinite(options.emissiveStrength ?? 0) || (options.emissiveStrength ?? 0) < 0) throw new Error('emissiveStrength must be finite and nonnegative');
  if (!Number.isFinite(options.alpha ?? 1) || (options.alpha ?? 1) < 0 || (options.alpha ?? 1) > 1) throw new Error('alpha must be in [0, 1]');
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const voxel of voxels) {
    if (!voxel || ![voxel.x, voxel.y, voxel.z].every(n => Number.isInteger(n) && Math.abs(n) <= MAX_CELL_COORDINATE)) {
      throw new Error('Voxel template coordinates must be integers in [-1000000, 1000000]');
    }
    if (voxel.sx !== 1 || voxel.sy !== 1 || voxel.sz !== 1) throw new Error('Voxel templates require unit voxels');
    triple(voxel.color, 'voxel color', true);
    if (!Number.isInteger(voxel.material ?? 0) || (voxel.material ?? 0) < 0 || (voxel.material ?? 0) > 65535) throw new Error('Invalid voxel material id');
    [voxel.x, voxel.y, voxel.z].forEach((n, axis) => { min[axis] = Math.min(min[axis]!, n); max[axis] = Math.max(max[axis]!, n); });
  }
  const meshingCells = voxels.length ? min.reduce((n, value, axis) => n * (max[axis]! - value + 1), 1) : 0;
  if (!Number.isSafeInteger(meshingCells) || meshingCells > maxMeshingCells) throw new Error('Voxel template AABB exceeds maxMeshingCells');
  // All validation and CPU meshing precede renderer allocations.
  const voxelCount = voxels.length;
  const name = options.name;
  const geometry = computeGreedyGeometry([...voxels], Boolean(options.flat));
  let master: Mesh | undefined, material: StandardMaterial | undefined;
  try {
    master = new Mesh(`${options.name}:template`, scene);
    if (geometry.positions.length) {
      applyGreedyGeometry(master, geometry);
      if (options.normalize !== false) normalizeMesh(master);
    }
    material = new StandardMaterial(`${options.name}:material`, scene);
    // Alpha dirties existing submeshes. Assign first so Babylon does not create
    // its scene-owned fallback material while those submeshes are materialless.
    master.material = material;
    material.diffuseColor = Color3.FromArray(options.tint ?? [1, 1, 1]);
    if (options.matte !== false) material.specularColor = new Color3(.04, .04, .04);
    material.emissiveColor = Color3.FromArray(options.emissive ?? [0, 0, 0]).scale(options.emissiveStrength ?? 0);
    material.alpha = options.alpha ?? 1;
    master.useVertexColors = true;
    master.hasVertexAlpha = material.alpha < 1;
    master.isPickable = false;
    master.setEnabled(false);
  } catch (error) {
    master?.dispose(false, false);
    material?.dispose();
    throw error;
  }
  const source = master, surface = material;
  let references = 0, closed = false, released = false, nextInstance = 0;
  const release = () => {
    if (!closed || references || released) return;
    released = true;
    scene.onDisposeObservable.remove(observer);
    source.dispose(false, false);
    surface.dispose();
  };
  const close = () => { closed = true; release(); };
  const observer = scene.onDisposeObservable.addOnce(close);
  return {
    get liveInstances() { return references; },
    get geometryCount() { return source.geometry ? 1 : 0; },
    get voxelCount() { return voxelCount; },
    get disposed() { return closed; },
    instantiate(instanceOptions = {}) {
      if (closed || scene.isDisposed || source.isDisposed()) throw new Error('Voxel template has been disposed');
      const { position, rotation, scale, parent } = instanceOptions;
      if (position) triple(position, 'position');
      if (rotation) triple(rotation, 'rotation');
      const scaling = typeof scale === 'number' ? [scale, scale, scale] : scale;
      if (scaling) {
        triple(scaling, 'scale');
        if (!scaling.every(n => n > 0)) throw new Error('scale must be positive');
      }
      if (parent && (parent.isDisposed() || parent.getScene() !== scene)) throw new Error('Voxel instance parent must be live and belong to the template scene');
      if (instanceOptions.name !== undefined && (typeof instanceOptions.name !== 'string' || !instanceOptions.name.length)) throw new Error('Instance name must be a nonempty string');
      let mesh: Mesh | undefined;
      try {
        mesh = source.clone(instanceOptions.name ?? `${name}:instance-${nextInstance++}`, parent ?? null, true) ?? undefined;
        if (!mesh) throw new Error('Voxel mesh clone failed');
        if (position) mesh.position.set(...position);
        if (rotation) mesh.rotation.set(...rotation);
        if (scaling) mesh.scaling.set(scaling[0]!, scaling[1]!, scaling[2]!);
        mesh.setEnabled(true);
        mesh.isPickable = false;
      } catch (error) { mesh?.dispose(false, false); throw error; }
      const instanceMesh = mesh;
      references++;
      let disposed = false;
      instanceMesh.onDisposeObservable.addOnce(() => { disposed = true; references--; release(); });
      return {
        mesh: instanceMesh,
        get disposed() { return disposed; },
        dispose() { if (!disposed) instanceMesh.dispose(false, false); },
      };
    },
    dispose: close,
  };
}
