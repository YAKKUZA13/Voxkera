import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { CharacterInstance } from './character-types.js';
import type { LodPlan } from './character-lod.js';

export type LodPair = { full: AbstractMesh; reduced: AbstractMesh; at: 1 | 2 };

export function selectLod(
  { near, far, band }: LodPlan,
  level: number,
  pixels: number,
  first: boolean,
): 0 | 1 | 2 {
  const h = first ? 0 : band;
  if (level === 0) return pixels < far - h ? 2 : pixels < near - h ? 1 : 0;
  if (level === 1) return pixels > near + h ? 0 : pixels < far - h ? 2 : 1;
  return pixels > near + h ? 0 : pixels > far + h ? 1 : 2;
}

export function bindLod(handle: CharacterInstance, pairs: LodPair[], plan: LodPlan) {
  const { root, metadata } = handle;
  const scene = root.getScene();
  const { min, max } = metadata.localBounds;
  const center = new Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  const world = Vector3.Zero(),
    view = Vector3.Zero();
  let level: 0 | 1 | 2 = 0,
    pixels = 0,
    first = true;
  function update(camera: Camera) {
    if (root.isDisposed() || camera.isDisposed() || camera.getScene() !== scene)
      throw new Error('LOD requires a live rig and camera in one scene');
    const matrix = root.computeWorldMatrix();
    Vector3.TransformCoordinatesToRef(center, matrix, world);
    Vector3.TransformCoordinatesToRef(world, camera.getViewMatrix(), view);
    const m = matrix.m;
    const scale = Math.max(
      Math.hypot(m[0], m[1], m[2]),
      Math.hypot(m[4], m[5], m[6]),
      Math.hypot(m[8], m[9], m[10]),
    );
    const p = camera.getProjectionMatrix().m;
    const w = Math.abs(view.z * p[11] + p[15]);
    const height = scene.getEngine().getRenderHeight(true) * camera.viewport.height;
    pixels =
      height > 0 && w > 1e-6
        ? (height * 0.5 * Math.abs(p[5]) * (max[1] - min[1]) * scale) / w
        : Infinity;
    const next = selectLod(plan, level, pixels, first);
    first = false;
    if (level === next) return;
    for (const { full, reduced, at } of pairs) {
      const wasReduced = level >= at,
        useReduced = next >= at;
      if (wasReduced === useReduced) continue;
      full.setEnabled(!useReduced);
      reduced.setEnabled(useReduced);
    }
    level = next;
  }
  const observer = scene.onBeforeRenderObservable.add(() => {
    if (scene.activeCamera && root.isEnabled()) update(scene.activeCamera);
  });
  root.onDisposeObservable.addOnce(() => scene.onBeforeRenderObservable.remove(observer));
  return Object.assign(handle, {
    lod: {
      get level() {
        return level;
      },
      get pixels() {
        return pixels;
      },
      update,
    },
  });
}
