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
  surfaces: readonly SurfaceGroup[], onClose: () => void) {
  const { capacity, bounds, measureBounds } = options;
  const poses = createPackedCharacterPoses(rig, capacity);
  const handles = new Float64Array(capacity);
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
    const groups = surfaces.map(({ material }, cohort) => {
      const members = new Float64Array(capacity);
      const parts = rig.parts.flatMap(({ id, pivot }) => {
        const source = masters.get(id);
        if (!source) return [];
        const mesh = source.clone(`packed:${id}:${cohort}`, null, true)!;
        meshes.push(mesh);
        const ranges = mesh.subMeshes.map(range => [range.materialIndex, range.verticesStart, range.verticesCount,
          range.indexStart, range.indexCount] as const);
        mesh.makeGeometryUnique();
        mesh.releaseSubMeshes();
        for (const range of ranges) new SubMesh(...range, mesh);
        mesh.material = material;
        mesh.isPickable = mesh.thinInstanceEnablePicking = true;
        mesh.doNotSyncBoundingInfo = true;
        const data = new Float32Array(capacity * 16);
        mesh.thinInstanceSetBuffer('matrix', data, 16, false);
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
        return [part];
      });
      return { members, parts, count: 0 };
    });

    function slot(handle: PackedCharacterHandle) {
      const index = handle % capacity;
      if (closed || handles[index] !== handle || !handle) throw new RangeError('Stale packed character handle');
      return index;
    }
    function place(handle: PackedCharacterHandle, x: number, y: number, z: number, yaw: number, size = 1) {
      slot(handle);
      if (![x, y, z, yaw, size].every(Number.isFinite) || size <= 0) throw new RangeError('Invalid packed character transform');
      Matrix.RotationYToRef(yaw, root);
      if (size !== 1) root.scaleInPlace(size);
      root.setRowFromFloats(3, x, y, z, 1);
      normalization.multiplyToRef(root, normalized);
      poses.setRoot(handle, normalized);
    }
    function retire(handle: PackedCharacterHandle) {
      const index = slot(handle);
      for (const socket of attachments.get(handle)?.values() ?? []) socket.dispose();
      attachments.delete(handle);
      handles[index] = 0;
      highlights[index] = 0;
      poses.release(handle);
    }
    function sync() {
      if (closed) return;
      poses.flush();
      renderedActors = 0;
      for (const group of groups) group.count = 0;
      for (let index = 0; index < handles.length; index++) {
        const handle = handles[index] as PackedCharacterHandle;
        if (!handle) continue;
        const group = groups[highlights[index]!]!;
        group.members[group.count++] = handle;
        renderedActors++;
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
      meshes.forEach(mesh => mesh.dispose(false, false));
      surfaces.forEach(group => group.dispose?.());
      onClose();
    }
    const observer = scene.onDisposeObservable.addOnce(dispose);
    return {
      meshes: Object.freeze(meshes),
      get liveCount() { return poses.liveCount; },
      get capacity() { return capacity; },
      spawn(x: number, y: number, z: number, yaw = 0, size = 1) {
        if (closed) throw new Error('Packed character batch was disposed');
        const handle = poses.spawn(normalization);
        handles[handle % capacity] = handle;
        try { place(handle, x, y, z, yaw, size); }
        catch (error) { retire(handle); throw error; }
        return handle;
      },
      place, release: retire, sync, dispose,
      setHighlighted(handle: PackedCharacterHandle, highlighted: boolean) {
        highlights[slot(handle)] = Number(highlighted && groups.length > 1);
      },
      applyPose: poses.applyPose,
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
