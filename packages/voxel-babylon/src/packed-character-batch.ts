import { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine.js';
import type { ReadonlyCharacterPartPose } from '@voxkera/voxel-core';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import type { CharacterMaterialOverrides, CharacterTemplate } from './character-types.js';
import { attachToCharacterSocket } from './character-attachment.js';
import { createPackedCharacterPoses, type PackedCharacterHandle } from './packed-character-poses.js';
import { lodKey } from './character-lod.js';
import { createPackedLod, packedRows, type PackedLod } from './packed-character-lod.js';
import { createAffineThinInstanceBounds } from './thin-instance-bounds.js';

export interface PackedCharacterBatchOptions {
  readonly capacity: number;
  readonly highlight?: CharacterMaterialOverrides;
  readonly bounds?: 'corners' | 'affine';
  readonly measureBounds?: boolean;
}

type Rig = Parameters<typeof createPackedCharacterPoses>[0];
type SurfaceGroup = { readonly material: MultiMaterial; dispose?(): void };
const factories = new WeakMap<CharacterTemplate, (options: PackedCharacterBatchOptions) => PackedCharacterBatch | undefined>();

export function registerPackedCharacterBatch(template: CharacterTemplate,
  factory: (options: PackedCharacterBatchOptions) => PackedCharacterBatch | undefined) {
  factories.set(template, factory);
}

/** Returns undefined for templates or graphics devices without thin instance support. */
export function createPackedCharacterBatch(template: CharacterTemplate, options: PackedCharacterBatchOptions) {
  return factories.get(template)?.(options);
}

export type PackedCharacterBatch = ReturnType<typeof openPackedCharacterBatch>;

export function openPackedCharacterBatch(scene: Scene, rig: Rig, masters: ReadonlyMap<string, Mesh>,
  scale: number, offset: readonly number[], options: PackedCharacterBatchOptions,
  surfaces: readonly SurfaceGroup[], onClose: () => void, track?: (source: Mesh, mesh: Mesh) => void, lod?: PackedLod) {
  const { capacity, bounds, measureBounds } = options;
  const poses = createPackedCharacterPoses(rig, capacity);
  const handles = new Float64Array(capacity);
  const selector = lod && createPackedLod(scene, lod, handles);
  // Keep the original slot order for legacy batches. Compact materials
  // and LOD can move a hit actor without shifting every following row.
  const stableRows = Boolean(selector || track);
  let membershipChanged = true, pending = true;
  const highlights = new Uint8Array(capacity);
  const attachments = new Map<PackedCharacterHandle, Map<string, TransformNode>>();
  const normalization = Matrix.Scaling(scale, scale, scale);
  normalization.setTranslationFromFloats(offset[0]!, offset[1]!, offset[2]!);
  const root = new Matrix(), normalized = new Matrix(), world = new Matrix(), rendered = new Matrix();
  const socketMatrix = new Matrix();
  const updateAffineBounds = bounds === 'affine' ? createAffineThinInstanceBounds() : undefined;
  const meshes: Mesh[] = [];
  let closed = false, uploads = 0, uploadedBytes = 0, renderedActors = 0;
  let boundsMs = 0, boundsUpdates = 0, cornerScans = 0, boundsRows = 0;
  try {
    function makePart(id: string, pivot: readonly number[], source: Mesh, name: string, material: MultiMaterial) {
      const mesh = source.clone(name, null, true)!;
      meshes.push(mesh);
      const ranges = mesh.subMeshes.map(range => [range.materialIndex, range.verticesStart, range.verticesCount,
        range.indexStart, range.indexCount] as const);
      mesh.makeGeometryUnique();
      mesh.releaseSubMeshes();
      for (const range of ranges) new SubMesh(...range, mesh);
      mesh.material = material;
      track?.(source, mesh);
      mesh.isPickable = mesh.thinInstanceEnablePicking = true;
      mesh.doNotSyncBoundingInfo = true;
      const data = new Float32Array(capacity * 16);
      mesh.thinInstanceSetBuffer('matrix', data, 16, false);
      // Babylon 7.54 counts four world-column bindings on the private
      // geometry, but its non-owning VertexBuffers release none. Mesh.dispose
      // releases one. Balance only the known remaining references after both
      // the mesh and its geometry have relinquished this exact buffer.
      const geometry = mesh.geometry;
      const buffer = mesh.getVertexBuffer('world0')?.getWrapperBuffer();
      const storage = buffer?.getBuffer();
      if (AbstractEngine.Version === '7.54.3' && buffer && storage?.references === 4 && geometry) mesh.onDisposeObservable.addOnce(() => {
        if (geometry.isDisposed() && buffer.getBuffer() === storage && storage.references === 3) {
          for (let i = 0; i < 3; i++) buffer.dispose();
        }
      });
      mesh.thinInstanceCount = 0;
      mesh.setEnabled(false);
      const pickMatrices: Matrix[] = [];
      let pickVersion = -1;
      const part = { mesh, data, ordinal: poses.partIndex(id)!, fromPivot: Matrix.Translation(-pivot[0], -pivot[1], -pivot[2]), version: 0 };
      // Babylon caches world matrix objects for ray tests. Populate them only on demand.
      mesh.thinInstanceGetWorldMatrices = () => {
        if (part.version !== pickVersion) {
          for (let row = 0; row < mesh.thinInstanceCount; row++) {
            const matrix = pickMatrices[row] ??= new Matrix();
            Matrix.FromArrayToRef(data, row * 16, matrix);
          }
          pickMatrices.length = mesh.thinInstanceCount;
          pickVersion = part.version;
        }
        return pickMatrices;
      };
      return part;
    }
    // One mesh per prepared visual and tint, even if all three LODs
    // are visible. Unchanged joints stay in a single group.
    const groups = surfaces.flatMap(({ material }, cohort) => {
      const buckets = new Map<number, ReturnType<typeof makePart>[]>();
      function add(key: number, part: ReturnType<typeof makePart>) {
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key)!.push(part);
      }
      for (const { id, pivot } of rig.parts) {
        const source = masters.get(id);
        if (!source) continue;
        const at = lod?.plan.switches.get(id) ?? 0;
        add(at, makePart(id, pivot, source, `packed:${id}:${cohort}`, material));
        if (at) add(-at, makePart(id, pivot, masters.get(lodKey(id))!, `packed:${id}:lod:${cohort}`, material));
      }
      return Array.from(buckets, ([key, parts]) => {
        const rows = stableRows ? packedRows(capacity, cohort, Math.abs(key), key < 0) : undefined;
        return { parts, rows, members: rows?.members ?? new Float64Array(capacity), count: 0 };
      });
    });

    function slot(handle: PackedCharacterHandle) {
      const index = handle % capacity;
      if (closed || handles[index] !== handle || !handle) throw new RangeError('Stale packed character handle');
      return index;
    }
    function place(handle: PackedCharacterHandle, x: number, y: number, z: number, yaw: number, size = 1) {
      const index = slot(handle);
      if (![x, y, z, yaw, size].every(Number.isFinite) || size <= 0) throw new RangeError('Invalid packed character transform');
      Matrix.RotationYToRef(yaw, root);
      if (size !== 1) root.scaleInPlace(size);
      root.setRowFromFloats(3, x, y, z, 1);
      pending = true;
      selector?.place(index, root);
      normalization.multiplyToRef(root, normalized);
      poses.setRoot(handle, normalized);
    }
    function retire(handle: PackedCharacterHandle) {
      const index = slot(handle);
      for (const socket of attachments.get(handle)?.values() ?? []) socket.dispose();
      attachments.delete(handle);
      handles[index] = 0;
      highlights[index] = 0;
      selector?.release(index);
      pending = membershipChanged = true;
      poses.release(handle);
    }
    function sync() {
      if (closed) return;
      poses.flush();
      pending = false;
      renderedActors = poses.liveCount;
      if (stableRows) {
        if (selector?.update() || membershipChanged) {
          for (const group of groups) {
            group.rows!.update(handles, highlights, selector?.levels);
            group.count = group.rows!.count;
          }
          membershipChanged = false;
        }
      } else {
        for (const group of groups) group.count = 0;
        for (let index = 0; index < handles.length; index++) {
          const handle = handles[index]!;
          if (!handle) continue;
          const group = groups[highlights[index]!]!;
          group.members[group.count++] = handle;
        }
      }
      for (const { count, members, parts } of groups) for (const part of parts) {
        const { mesh, data } = part;
        let first = count, last = -1;
        for (let row = 0; row < count; row++) {
          poses.copyPartMatrix(members[row] as PackedCharacterHandle, part.ordinal, world);
          part.fromPivot.multiplyToRef(world, rendered);
          const start = row * 16;
          for (let component = 0; component < 16; component++) {
            if (data[start + component] === Math.fround(rendered.m[component]!)) continue;
            rendered.copyToArray(data, start);
            first = Math.min(first, row);
            last = row;
            break;
          }
        }
        const countChanged = count !== mesh.thinInstanceCount;
        if (countChanged) {
          mesh.thinInstanceCount = count;
          mesh.setEnabled(count > 0);
        }
        if (last >= 0) {
          const range = data.subarray(first * 16, (last + 1) * 16);
          mesh.thinInstancePartialBufferUpdate('matrix', range, first * 16);
          uploads++;
          uploadedBytes += range.byteLength;
        }
        if (countChanged || last >= 0) {
          part.version++;
          if (count) {
            const started = measureBounds ? performance.now() : 0;
            const projected = updateAffineBounds?.(mesh, data, count);
            if (!projected) mesh.thinInstanceRefreshBoundingInfo();
            if (measureBounds) {
              boundsMs += performance.now() - started;
              boundsUpdates++;
              cornerScans += Number(!projected);
              boundsRows += count;
            }
          }
        }
      }
      for (const [handle, sockets] of attachments) for (const [id, socket] of sockets) {
        poses.copySocketMatrix(handle, id, socketMatrix);
        socket.freezeWorldMatrix(socketMatrix.clone());
      }
    }
    function dispose() {
      if (closed) return;
      for (const handle of handles) if (handle) retire(handle as PackedCharacterHandle);
      closed = true;
      scene.onDisposeObservable.remove(observer);
      if (cameraObserver) scene.onBeforeRenderObservable.remove(cameraObserver);
      meshes.forEach(mesh => mesh.dispose(false, false));
      surfaces.forEach(group => group.dispose?.());
      onClose();
    }
    const observer = scene.onDisposeObservable.addOnce(dispose);
    // A camera-only change can occur after the game's explicit sync.
    // Never implicitly publish a half-written simulation frame.
    const cameraObserver = selector && scene.onBeforeRenderObservable.add(() => {
      if (!closed && !pending && selector.update()) {
        membershipChanged = true;
        sync();
      }
    });
    return {
      meshes: Object.freeze(meshes),
      get liveCount() { return poses.liveCount; },
      get capacity() { return capacity; },
      spawn(x: number, y: number, z: number, yaw = 0, size = 1) {
        if (closed) throw new Error('Packed character batch was disposed');
        const handle = poses.spawn(normalization);
        handles[handle % capacity] = handle;
        membershipChanged = true;
        try { place(handle, x, y, z, yaw, size); }
        catch (error) { retire(handle); throw error; }
        return handle;
      },
      place, release: retire, sync, dispose,
      setHighlighted(handle: PackedCharacterHandle, highlighted: boolean) {
        const index = slot(handle), next = Number(highlighted && surfaces.length > 1);
        if (next !== highlights[index]) {
          highlights[index] = next;
          pending = membershipChanged = true;
        }
      },
      applyPose(handle: PackedCharacterHandle, pose: readonly ReadonlyCharacterPartPose[]) {
        poses.applyPose(handle, pose);
        pending = true;
      },
      socketPosition(handle: PackedCharacterHandle, id: string, target: Vector3): boolean {
        slot(handle);
        if (!poses.hasSocket(id)) return false;
        poses.update(handle);
        poses.copySocketMatrix(handle, id, socketMatrix);
        socketMatrix.getTranslationToRef(target);
        return true;
      },
      attach(handle: PackedCharacterHandle, id: string, child: TransformNode, modelScale?: number, anchor?: TransformNode) {
        slot(handle);
        if (!poses.hasSocket(id)) throw new Error('Invalid attachment/socket');
        let sockets = attachments.get(handle);
        if (!sockets) attachments.set(handle, sockets = new Map());
        let socket = sockets.get(id);
        if (!socket) {
          socket = new TransformNode(`packed-socket:${id}`, scene);
          sockets.set(id, socket);
          poses.update(handle);
          poses.copySocketMatrix(handle, id, socketMatrix);
          socket.freezeWorldMatrix(socketMatrix.clone());
        }
        return attachToCharacterSocket(socket, child, modelScale, anchor);
      },
      resolvePick(mesh: AbstractMesh, index: number): PackedCharacterHandle | undefined {
        if (!Number.isInteger(index)) return;
        for (const group of groups) {
          if (index >= 0 && index < group.count && group.parts.some(part => part.mesh === mesh)) {
            const handle = group.members[index] as PackedCharacterHandle;
            return handles[handle % capacity] === handle ? handle : undefined;
          }
        }
      },
      stats: () => ({ renderedActors, uploads, uploadedBytes, poseBytes: poses.storageBytes }),
      boundsStats: () => measureBounds ? { boundsMs, boundsUpdates, cornerScans, boundsRows } : undefined,
    };
  } catch (error) {
    meshes.forEach(mesh => mesh.dispose(false, false));
    surfaces.forEach(group => group.dispose?.());
    throw error;
  }
}
