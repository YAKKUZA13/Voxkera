/** Renderer-independent XZ collision queries. All times are fractions of [from,to]. */
export interface PointXZ { readonly x: number; readonly z: number }
export interface AabbXZ { readonly minX: number; readonly minZ: number; readonly maxX: number; readonly maxZ: number }
export interface CircleXZ extends PointXZ { readonly radius: number }
export interface SweepContactXZ {
  readonly time: number;
  /** Centre of the moving circle at first contact, in world coordinates. */
  readonly point: PointXZ;
  /** Unit normal pointing from the stationary obstacle towards the moving circle. */
  readonly normal: PointXZ;
  /** True only when the initial configuration penetrates, rather than merely touches. */
  readonly overlap: boolean;
}

const EPSILON = 1e-10;
export const GEOMETRY_COORDINATE_LIMIT = 1e9;

function scalar(value: number, name: string): void {
  if (!Number.isFinite(value) || Math.abs(value) > GEOMETRY_COORDINATE_LIMIT) {
    throw new RangeError(`${name} must be finite and within +/-${GEOMETRY_COORDINATE_LIMIT}`);
  }
}
function point(value: PointXZ, name: string): void { scalar(value.x, `${name}.x`); scalar(value.z, `${name}.z`); }
function radiusValue(value: number): void { scalar(value, 'radius'); if (value < 0) throw new RangeError('radius must be nonnegative'); }
function unit(x: number, z: number, fallbackX = 1, fallbackZ = 0): PointXZ {
  const length = Math.hypot(x, z);
  return length > 0 ? { x: x / length, z: z / length } : { x: fallbackX, z: fallbackZ };
}
function at(from: PointXZ, dx: number, dz: number, time: number): PointXZ {
  return { x: from.x + dx * time, z: from.z + dz * time };
}

/** Closed-set query: an initial touching contact is returned even when moving away. */
export function sweepCircleCircle(from: PointXZ, to: PointXZ, radius: number, circle: CircleXZ): SweepContactXZ | null {
  point(from, 'from'); point(to, 'to'); point(circle, 'circle'); radiusValue(radius); radiusValue(circle.radius);
  const dx = to.x - from.x, dz = to.z - from.z;
  const ox = from.x - circle.x, oz = from.z - circle.z;
  const sum = radius + circle.radius;
  const distance = Math.hypot(ox, oz);
  if (distance <= sum) {
    const fallback = unit(-dx, -dz);
    return { time: 0, point: { ...from }, normal: unit(ox, oz, fallback.x, fallback.z), overlap: distance < sum };
  }
  const length = Math.hypot(dx, dz);
  if (length === 0) return null;
  const ux = dx / length, uz = dz / length;
  const along = -(ox * ux + oz * uz);
  if (along <= 0) return null;
  // Project onto a unit basis instead of subtracting b²-a*c. The latter loses
  // the entire radius when a long cast passes a small distant circle.
  let perpendicular = Math.abs(ox * uz - oz * ux);
  const error = 8 * Number.EPSILON * (Math.abs(ox * uz) + Math.abs(oz * ux));
  if (perpendicular > sum + error) return null;
  perpendicular = Math.min(sum, perpendicular);
  const halfChord = Math.sqrt(sum - perpendicular) * Math.sqrt(sum + perpendicular);
  // Stable near the starting boundary too: (d-r)(d+r)/(along+halfChord).
  const entryDistance = along > halfChord * 2 ? along - halfChord
    : (distance - sum) * ((distance + sum) / (along + halfChord));
  const time = entryDistance / length;
  // Do not admit a root beyond the segment with a fixed time epsilon: on a
  // long cast that would invent contacts a macroscopic distance past `to`.
  if (time < 0 || time > 1) return null;
  const t = time, hit = at(from, dx, dz, t);
  return { time: t, point: hit, normal: unit(hit.x - circle.x, hit.z - circle.z), overlap: false };
}

/** Exact rounded-rectangle sweep, including circular corners (not an expanded-AABB approximation). */
export function sweepCircleAabb(from: PointXZ, to: PointXZ, radius: number, box: AabbXZ): SweepContactXZ | null {
  point(from, 'from'); point(to, 'to'); radiusValue(radius);
  scalar(box.minX, 'box.minX'); scalar(box.maxX, 'box.maxX'); scalar(box.minZ, 'box.minZ'); scalar(box.maxZ, 'box.maxZ');
  if (box.minX > box.maxX || box.minZ > box.maxZ) throw new RangeError('box minima must not exceed maxima');
  const dx = to.x - from.x, dz = to.z - from.z;
  const closestX = Math.max(box.minX, Math.min(box.maxX, from.x));
  const closestZ = Math.max(box.minZ, Math.min(box.maxZ, from.z));
  const ox = from.x - closestX, oz = from.z - closestZ, distance = Math.hypot(ox, oz);
  if (distance <= radius) {
    let normal: PointXZ;
    let overlap = distance < radius;
    if (distance > 0) normal = unit(ox, oz);
    else {
      // Fixed tie order gives a stable normal for inside/degenerate configurations.
      const sides = [from.x - box.minX, box.maxX - from.x, from.z - box.minZ, box.maxZ - from.z];
      const nearest = sides.indexOf(Math.min(...sides));
      normal = [{ x: -1, z: 0 }, { x: 1, z: 0 }, { x: 0, z: -1 }, { x: 0, z: 1 }][nearest];
      overlap ||= Math.min(...sides) > 0;
    }
    return { time: 0, point: { ...from }, normal, overlap };
  }
  if (dx === 0 && dz === 0) return null;
  let best: SweepContactXZ | null = null;
  const accept = (time: number, normal: PointXZ, within: (p: PointXZ) => boolean) => {
    if (time < 0 || time > 1) return;
    const t = time, p = at(from, dx, dz, t);
    if (within(p) && (!best || t < best.time)) best = { time: t, point: p, normal, overlap: false };
  };
  const zSide = (p: PointXZ) => p.z >= box.minZ && p.z <= box.maxZ;
  const xSide = (p: PointXZ) => p.x >= box.minX && p.x <= box.maxX;
  if (dx > 0) accept((box.minX - radius - from.x) / dx, { x: -1, z: 0 }, zSide);
  if (dx < 0) accept((box.maxX + radius - from.x) / dx, { x: 1, z: 0 }, zSide);
  if (dz > 0) accept((box.minZ - radius - from.z) / dz, { x: 0, z: -1 }, xSide);
  if (dz < 0) accept((box.maxZ + radius - from.z) / dz, { x: 0, z: 1 }, xSide);
  for (const [x, sx] of [[box.minX, -1], [box.maxX, 1]]) {
    for (const [z, sz] of [[box.minZ, -1], [box.maxZ, 1]]) {
      const corner = sweepCircleCircle(from, to, radius, { x, z, radius: 0 });
      if (!corner) continue;
      if ((corner.point.x - x) * sx >= -EPSILON && (corner.point.z - z) * sz >= -EPSILON
        && (!best || corner.time < best.time)) best = corner;
    }
  }
  return best;
}
