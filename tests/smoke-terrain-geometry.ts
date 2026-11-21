import assert from 'node:assert/strict';
import {
  sweepCircleAabb, sweepCircleCircle, SpatialHashXZ, DynamicNavigationGrid,
  type PointXZ, type AabbXZ, type SpatialItemXZ,
} from '@voxkera/engine-terrain';

const close = (actual: number, expected: number, epsilon = 1e-9) => assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected}`);
const box = { minX: 0, maxX: 1, minZ: 0, maxZ: 1 };
const face = sweepCircleAabb({ x: -2, z: .5 }, { x: 3, z: .5 }, .25, box)!;
close(face.time, .35); close(face.point.x, -.25); assert.deepEqual(face.normal, { x: -1, z: 0 });
const corner = sweepCircleAabb({ x: -2, z: -2 }, { x: 1, z: 1 }, 1, box)!;
close(corner.time, (2 - Math.SQRT1_2) / 3); close(corner.normal.x, -Math.SQRT1_2);
assert.equal(sweepCircleAabb({ x: -.9, z: -.9 }, { x: -.8, z: -.8 }, 1, box), null, 'expanded AABB corners must not be solid');
assert.equal(sweepCircleAabb({ x: -2, z: 3 }, { x: 3, z: 3 }, .25, box), null);
assert.equal(sweepCircleAabb({ x: -1, z: .5 }, { x: -1, z: .5 }, .2, box), null);
assert.equal(sweepCircleAabb({ x: .5, z: .5 }, { x: .5, z: .5 }, .2, box)?.overlap, true);
assert.equal(sweepCircleAabb({ x: -.2, z: .5 }, { x: -1, z: .5 }, .2, box)?.overlap, false);
const tangent = sweepCircleCircle({ x: -2, z: 1 }, { x: 2, z: 1 }, 0, { x: 0, z: 0, radius: 1 })!;
close(tangent.time, .5); close(tangent.normal.z, 1);
assert.equal(sweepCircleCircle({ x: 0, z: 0 }, { x: 0, z: 0 }, 1, { x: 0, z: 0, radius: 1 })?.overlap, true);
assert.equal(sweepCircleCircle({ x: -3, z: 0 }, { x: -2, z: 0 }, .5, { x: 0, z: 0, radius: 1 }), null);
const longCast = sweepCircleCircle({ x: -1e9, z: 0 }, { x: 1e9, z: 0 }, .25, { x: 0, z: 0, radius: .75 })!;
close(longCast.time, (1e9 - 1) / 2e9, 1e-15); close(longCast.point.x, -1, 1e-7);
const offsetCast = sweepCircleCircle({ x: -1e9, z: .6 }, { x: 1e9, z: .6 }, 0, { x: 0, z: 0, radius: 1 })!;
close(offsetCast.point.x, -.8, 1e-7);
assert.equal(sweepCircleCircle({ x: -1e9, z: 1.001 }, { x: 1e9, z: 1.001 }, 0, { x: 0, z: 0, radius: 1 }), null);
const translatedCast = sweepCircleCircle({ x: 1e9 - 10, z: 1e9 }, { x: 1e9, z: 1e9 }, .25, { x: 1e9 - 3, z: 1e9, radius: .75 })!;
close(translatedCast.time, .6, 1e-12); close(translatedCast.point.x, 1e9 - 4, 1e-7);
const tinyCast = sweepCircleCircle({ x: -3e-200, z: 0 }, { x: 3e-200, z: 0 }, 0, { x: 0, z: 0, radius: 1e-200 })!;
close(tinyCast.time, 1 / 3, 1e-12);
assert.equal(sweepCircleCircle({ x: -1e9, z: 0 }, { x: 0, z: 0 }, 0, { x: .05, z: 0, radius: 0 }), null, 'long casts cannot contact beyond their endpoint');
assert.equal(sweepCircleAabb({ x: -1e9, z: 0 }, { x: 0, z: 0 }, 0, { minX: .05, maxX: 1, minZ: -1, maxZ: 1 }), null);
assert.equal(sweepCircleAabb({ x: -2, z: .5 }, { x: 0, z: .5 }, 0, box)?.time, 1);
assert.throws(() => sweepCircleAabb({ x: NaN, z: 0 }, { x: 0, z: 0 }, 1, box), RangeError);
assert.throws(() => sweepCircleAabb({ x: 0, z: 0 }, { x: 0, z: 0 }, 1, { ...box, maxX: -1 }), RangeError);
assert.throws(() => sweepCircleCircle({ x: 0, z: 0 }, { x: Infinity, z: 0 }, 1, { x: 0, z: 0, radius: 1 }), RangeError);
assert.throws(() => sweepCircleCircle({ x: 0, z: 0 }, { x: 1, z: 0 }, -1, { x: 0, z: 0, radius: 1 }), RangeError);

// An independent sampled distance oracle catches missing contacts, wrong first
// roots and expanded-box corner false positives without reusing sweep logic.
let seed = 0x412afd;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x100000000);
const sample = (a: PointXZ, b: PointXZ, time: number): PointXZ => ({ x: a.x + (b.x - a.x) * time, z: a.z + (b.z - a.z) * time });
const boxDistance = (p: PointXZ, b: AabbXZ): number => Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minZ - p.z, 0, p.z - b.maxZ));
for (let trial = 0; trial < 240; trial++) {
  const a = { x: random() * 12 - 6, z: random() * 12 - 6 }, b = { x: random() * 12 - 6, z: random() * 12 - 6 };
  const radius = .05 + random() * 1.5, cx = random() * 4 - 2, cz = random() * 4 - 2;
  const obstacle = { minX: cx - random() * 2 - .1, maxX: cx + random() * 2 + .1, minZ: cz - random() * 2 - .1, maxZ: cz + random() * 2 + .1 };
  const circle = { x: cx, z: cz, radius: random() * 2 + .1 };
  for (const kind of ['box', 'circle'] as const) {
    const distance = (p: PointXZ) => kind === 'box' ? boxDistance(p, obstacle) - radius : Math.hypot(p.x - circle.x, p.z - circle.z) - radius - circle.radius;
    const hit = kind === 'box' ? sweepCircleAabb(a, b, radius, obstacle) : sweepCircleCircle(a, b, radius, circle);
    let firstSample: number | null = null;
    const steps = 4096;
    for (let i = 0; i <= steps; i++) if (distance(sample(a, b, i / steps)) <= 0) { firstSample = i / steps; break; }
    if (firstSample !== null) {
      assert.ok(hit, `missed ${kind} trial ${trial}`);
      assert.ok(hit.time <= firstSample + 1e-8 && hit.time >= firstSample - 1 / steps - 1e-7, `incorrect ${kind} contact time`);
    }
    if (hit) {
      assert.ok(hit.time >= 0 && hit.time <= 1);
      close(Math.hypot(hit.normal.x, hit.normal.z), 1);
      if (!hit.overlap) close(distance(hit.point), 0, 1e-7);
      if (hit.time > 1e-5) assert.ok(distance(sample(a, b, hit.time - 1e-5)) >= -1e-7, 'contact must be the first root');
    }
  }
}

const items: SpatialItemXZ[] = Array.from({ length: 300 }, (_, i) => ({ id: `item-${String(i).padStart(3, '0')}`, x: random() * 80 - 40, z: random() * 80 - 40, radius: random() * 2 }));
const hash = new SpatialHashXZ(4), reversed = new SpatialHashXZ(4);
items.forEach(item => hash.insert(item)); [...items].reverse().forEach(item => reversed.insert(item));
for (let i = 0; i < 100; i++) {
  const x = random() * 80 - 40, z = random() * 80 - 40, radius = random() * 8;
  const candidates = hash.query(x, z, radius).map(item => item.id);
  assert.deepEqual(candidates, reversed.query(x, z, radius).map(item => item.id));
  for (const item of items) if (Math.hypot(item.x - x, item.z - z) <= radius + item.radius) assert.ok(candidates.includes(item.id), 'broadphase false negative');
}
const oldSize = hash.size;
assert.equal(Object.isFrozen(hash.all()[0]), true, 'returned coordinates cannot invalidate spatial buckets');
assert.throws(() => Object.assign(hash.all()[0]!, { x: 999 }), TypeError);
assert.throws(() => hash.insert({ id: 'bad', x: 0, z: 0, radius: Infinity }));
assert.equal(hash.size, oldSize);
assert.throws(() => hash.query(0, 0, 1e9));
hash.insert({ ...items[0]!, x: 100, z: 100 }); assert.equal(hash.size, oldSize);
assert.equal(hash.remove(items[0]!.id), true); assert.equal(hash.remove(items[0]!.id), false);
hash.clear(); assert.equal(hash.size, 0);

const occupancy = new DynamicNavigationGrid(4, 3);
occupancy.setBlockedCells('a', [0, 1, 1]); occupancy.setBlockedCells('b', [1, 2]);
occupancy.removeOwner('a'); assert.equal(occupancy.isBlocked(0, 0), false); assert.equal(occupancy.isBlocked(1, 0), true);
const mask = occupancy.snapshot(); mask.fill(0); assert.equal(occupancy.isBlocked(1, 0), true);
assert.throws(() => occupancy.setBlockedCells('b', [2, 20])); assert.equal(occupancy.isBlocked(1, 0), true, 'invalid replacement is atomic');
occupancy.setBlockedCells('b', [4]); assert.equal(occupancy.isBlocked(1, 0), false); assert.equal(occupancy.isBlocked(0, 1), true);
occupancy.removeOwner('b'); assert.equal(occupancy.ownerCount, 0);
assert.equal(occupancy.isBlocked(-1, 0), true); assert.equal(occupancy.isBlocked(.5, 0), true);
assert.throws(() => new DynamicNavigationGrid(1e9, 1e9));
assert.throws(() => new SpatialHashXZ(0));
const bounded = new DynamicNavigationGrid(2, 2, { maxOwners: 1, maxReferences: 2 });
bounded.setBlockedCells('a', [0, 1]); assert.throws(() => bounded.setBlockedCells('b', [2]));
assert.throws(() => bounded.setBlockedCells('a', [0, 1, 2])); assert.equal(bounded.isBlocked(1, 0), true);
console.log('PASS XZ geometry: exact sweeps + 480 independent sampled oracles, stable spatial broadphase + 100 brute-force queries, atomic overlapping occupancy');
