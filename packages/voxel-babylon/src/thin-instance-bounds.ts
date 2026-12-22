import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';

/** Projects the immutable local AABB onto each axis of an affine instance matrix. */
export function createAffineThinInstanceBounds() {
  const lower = new Vector3();
  const upper = new Vector3();
  const extrema = new Float64Array(6);
  return (mesh: Mesh, matrices: Float32Array, count: number): boolean => {
    // Let Babylon initialize the source bounds and its per-instance picking state.
    const source = mesh.rawBoundingInfo;
    if (!source) return false;
    const { x: lowX, y: lowY, z: lowZ } = source.minimum;
    const { x: highX, y: highY, z: highZ } = source.maximum;

    for (let axis = 0; axis < 3; axis++) {
      let minimum = Infinity;
      let maximum = -Infinity;
      for (let offset = axis; offset < count * 16; offset += 16) {
        const x = matrices[offset]!, y = matrices[offset + 4]!, z = matrices[offset + 8]!;
        const translation = matrices[offset + 12]!;
        // The signed extremes select the same corners and use the same sum order as Babylon.
        minimum = Math.min(minimum,
          (x < 0 ? highX : lowX) * x + (y < 0 ? highY : lowY) * y + (z < 0 ? highZ : lowZ) * z + translation);
        maximum = Math.max(maximum,
          (x < 0 ? lowX : highX) * x + (y < 0 ? lowY : highY) * y + (z < 0 ? lowZ : highZ) * z + translation);
      }
      if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) return false;
      extrema[axis] = minimum;
      extrema[axis + 3] = maximum;
    }
    lower.set(extrema[0]!, extrema[1]!, extrema[2]!);
    upper.set(extrema[3]!, extrema[4]!, extrema[5]!);
    mesh.getBoundingInfo().reConstruct(lower, upper);
    mesh._updateBoundingInfo();
    return true;
  };
}
