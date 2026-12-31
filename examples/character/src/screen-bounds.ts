import type { Scene } from '@babylonjs/core/scene.js';
import { Vector3, Matrix } from '@babylonjs/core/Maths/math.vector.js';
import type { Rect } from './region-review.js';

/** In CSS pixels. Ignore incidental grazes, but allow a tight detail inside a large object. */
export function intersects(scene: Scene, rect: Rect, corners: Vector3[]) {
  const canvas = scene.getEngine().getRenderingCanvas()!;
  const viewport = scene.activeCamera!.viewport.toGlobal(canvas.clientWidth, canvas.clientHeight);
  const pts = corners.map(p => Vector3.Project(p, Matrix.IdentityReadOnly, scene.getTransformMatrix(), viewport));
  function overlaps(axis: 'x' | 'y', size: number) {
    const values = pts.map(p => p[axis]);
    const min = Math.min(...values), max = Math.max(...values);
    const overlap = Math.min(max, rect[axis]+size) - Math.max(min, rect[axis]);
    // A tile center is a point, so zero overlap counts only inside the rectangle.
    return overlap >= .1 * Math.min(size, max-min);
  }
  return overlaps('x',rect.width) && overlaps('y',rect.height);
}
