import type { Scene } from '@babylonjs/core/scene.js';
import { Vector3, type Matrix } from '@babylonjs/core/Maths/math.vector.js';
import type { CharacterGeometryMetadata } from './character-types.js';
import type { LodPlan } from './character-lod.js';
import { selectLod } from './character-lod-view.js';

export type PackedLod = { plan: LodPlan; metadata: CharacterGeometryMetadata };

// Project the same rest-space centre and height as the object rig. Sample
// the camera once per batch, never once per part or once per actor.
export function createPackedLod(
  scene: Scene,
  { plan, metadata }: PackedLod,
  handles: Float64Array,
) {
  const { min, max } = metadata.localBounds;
  const center = new Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  const world = Vector3.Zero();
  const placement = new Float64Array(handles.length * 4);
  const levels = new Uint8Array(handles.length);
  const fresh = new Uint8Array(handles.length).fill(1);
  let a = NaN,
    b = NaN,
    c = NaN,
    d = NaN,
    focal = NaN,
    z = NaN,
    w = NaN;
  let moved = true;
  return {
    levels,
    place(slot: number, root: Matrix) {
      Vector3.TransformCoordinatesToRef(center, root, world);
      const i = slot * 4,
        m = root.m;
      const height =
        (max[1] - min[1]) *
        Math.max(
          Math.hypot(m[0], m[1], m[2]),
          Math.hypot(m[4], m[5], m[6]),
          Math.hypot(m[8], m[9], m[10]),
        );
      if (
        placement[i] === world.x &&
        placement[i + 1] === world.y &&
        placement[i + 2] === world.z &&
        placement[i + 3] === height
      )
        return;
      placement[i] = world.x;
      placement[i + 1] = world.y;
      placement[i + 2] = world.z;
      placement[i + 3] = height;
      moved = true;
    },
    release(slot: number) {
      levels[slot] = 0;
      fresh[slot] = 1;
      moved = true;
    },
    update() {
      const camera = scene.activeCamera;
      if (!camera || camera.isDisposed()) return false;
      const v = camera.getViewMatrix().m,
        p = camera.getProjectionMatrix().m;
      const f =
        scene.getEngine().getRenderHeight(true) * camera.viewport.height * 0.5 * Math.abs(p[5]);
      if (
        !moved &&
        a === v[2] &&
        b === v[6] &&
        c === v[10] &&
        d === v[14] &&
        focal === f &&
        z === p[11] &&
        w === p[15]
      )
        return false;
      a = v[2];
      b = v[6];
      c = v[10];
      d = v[14];
      focal = f;
      z = p[11];
      w = p[15];
      moved = false;
      let changed = false;
      for (let slot = 0; slot < handles.length; slot++) {
        if (!handles[slot]) continue;
        const i = slot * 4;
        const depth = placement[i]! * a + placement[i + 1]! * b + placement[i + 2]! * c + d;
        const denominator = Math.abs(depth * z + w);
        const pixels =
          focal > 0 && denominator > 1e-6 ? (focal * placement[i + 3]!) / denominator : Infinity;
        const next = selectLod(plan, levels[slot]!, pixels, Boolean(fresh[slot]));
        fresh[slot] = 0;
        if (next !== levels[slot]) {
          levels[slot] = next;
          changed = true;
        }
      }
      return changed;
    },
  };
}

// A row belongs to the full or reduced side of one switch threshold.
// Swap the tail into any vacated slot, keeping all unrelated rows stable.
export function packedRows(capacity: number, cohort: number, at: number, reduced: boolean) {
  const members = new Float64Array(capacity);
  const slots = new Uint32Array(capacity);
  let count = 0;
  return {
    members,
    get count() {
      return count;
    },
    update(handles: Float64Array, highlights: Uint8Array, levels?: Uint8Array) {
      const belongs = (i: number) =>
        highlights[i] === cohort && (!at || (reduced ? levels![i]! >= at : levels![i]! < at));
      for (let row = 0; row < count; ) {
        const handle = members[row]!,
          slot = handle % capacity;
        if (handle === handles[slot] && belongs(slot)) {
          row++;
          continue;
        }
        slots[slot] = 0;
        const tail = members[--count]!;
        if (row < count) {
          members[row] = tail;
          slots[tail % capacity] = row + 1;
        }
      }
      for (let slot = 0; slot < capacity; slot++) {
        if (!handles[slot] || slots[slot] || !belongs(slot)) continue;
        members[count++] = handles[slot]!;
        slots[slot] = count;
      }
    },
  };
}
