import assert from 'node:assert/strict';
import { traverseVoxelGrid, type VoxelGridBounds, type VoxelGridPoint, type VoxelRay } from '@voxkera/voxel-core';
import { terrainHit } from '../../examples/terrain/src/lod-audit.js';

type Solid = { x: number; y: number; z: number; material: number };
type Hit = Solid & { t: number };

function field(width: number, side: Parameters<typeof terrainHit>[0]['side'], depth: number, solids: Solid[]) {
  const cells = new Uint16Array(width * side * depth);
  const offset = (x: number, y: number, z: number) => x + width * (y + side * z);
  const read = (x: number, y: number, z: number) => cells[offset(x, y, z)];
  const set = (solid: Solid) => { cells[offset(solid.x, solid.y, solid.z)] = solid.material; };
  for (const solid of solids) set(solid);
  return { width, side, depth, read, set };
}

function demoPick(world: ReturnType<typeof field>, ray: VoxelRay, end?: number): Hit | null {
  return terrainHit(world, ray, end === undefined ? 'diagonal' : 'supercover', end);
}

/** Separate slab intersections, one per occupied unit cube. */
function slab(ray: VoxelRay, cell: VoxelGridPoint, includeTouches: boolean) {
  let enter = 0, exit = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const o = ray.origin[axis], d = ray.direction[axis], value = cell[axis];
    if (d === 0) {
      // Parallel rays on a shared plane belong to the positive-side cell.
      if (o < value - .5 || o >= value + .5) return null;
      continue;
    }
    const a = (value - .5 - o) / d, b = (value + .5 - o) / d;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
  }
  if (exit < enter || (!includeTouches && exit === enter)) return null;
  return enter;
}

function brute(ray: VoxelRay, solids: Solid[], end = Infinity, includeTouches = false) {
  let nearest: Hit | null = null;
  for (const solid of solids) {
    const t = slab(ray, [solid.x, solid.y, solid.z], includeTouches);
    if (t !== null && t <= end && (!nearest || t < nearest.t)) nearest = { ...solid, t };
  }
  return nearest;
}

function sameHit(actual: Hit | null, expected: Hit | null, label: string) {
  if (actual && expected) {
    assert.deepEqual([actual.x, actual.y, actual.z, actual.material], [expected.x, expected.y, expected.z, expected.material], label);
    assert.ok(Math.abs(actual.t - expected.t) <= 1e-9, label + ': ray parameter');
    return;
  }
  assert.equal(actual, expected, label);
}

export function pickingCases(next: () => number) {
  const width = 64, side = 16, depth = 64;
  const solids: Solid[] = [];
  for (let z = 0; z < depth; z++) for (let x = 0; x < width; x++) {
    if (next() < .35) solids.push({ x, y: Math.floor(next() * 8), z, material: 1 + (x + z) % 31 });
  }
  const world = field(width, side, depth, solids);
  const rays: VoxelRay[] = Array.from({ length: 512 }, (_, index) => {
    const x = next() * width - .5, z = next() * depth - .5;
    if (index % 2 === 0) return { origin: [x, 21, z], direction: [next() - .5, -2, next() - .5] };
    return { origin: [-7, next() * 10, z], direction: [2, next() - .5, next() - .5] };
  });
  const segments = rays.map((ray, i) => ({ ray, end: i % 2 === 0 ? 8 : 18 }));
  rays.forEach((ray, i) => sameHit(demoPick(world, ray), brute(ray, solids), `seeded pick ${i}`));
  segments.forEach(({ ray, end }, i) => sameHit(demoPick(world, ray, end), brute(ray, solids, end, true), `seeded segment ${i}`));

  const edge = { x: 1, y: 0, z: 0, material: 11 };
  const otherEdge = { x: 0, y: 1, z: 0, material: 17 };
  const target = { x: 2, y: 2, z: 0, material: 19 };
  const seam = { x: 16, y: 1, z: 0, material: 23 };
  const seamFar = { x: 17, y: 1, z: 0, material: 29 };
  const fixture = field(20, 16, 4, [edge, otherEdge, target, seam, seamFar]);
  const diagonal: VoxelRay = { origin: [0, 0, 0], direction: [1, 1, 0] };
  const alongSeam: VoxelRay = { origin: [15.5, 1, 0], direction: [2, 0, 0] };
  sameHit(demoPick(fixture, diagonal), { ...target, t: 1.5 }, 'picking skips zero-width cells');
  sameHit(demoPick(fixture, diagonal, .5), { ...edge, t: .5 }, 'supercover tie order and inclusive end');
  sameHit(demoPick(fixture, diagonal, .5 - 1e-7), null, 'supercover finite segment rejects later tie');
  sameHit(demoPick(fixture, alongSeam), { ...seam, t: 0 }, 'direction at boundary with nonunit ray');
  sameHit(demoPick(fixture, { origin: [15, 1, 0], direction: [-1, 0, 0] }), { ...otherEdge, t: 14.5 }, 'reverse ray goes away from seam');
  fixture.set({ ...seam, material: 0 });
  sameHit(demoPick(fixture, alongSeam), { ...seamFar, t: .5 }, 'removed voxel is skipped immediately');
  fixture.set({ ...seam, material: 71 });
  sameHit(demoPick(fixture, alongSeam), { ...seam, material: 71, t: 0 }, 'published edit material');

  const negative: VoxelGridBounds = { min: [-3, -1, -2], max: [1, 1, 0] };
  const cellRay: VoxelRay = { origin: [-1.5, 0, -1], direction: [-2, 0, 0] };
  const expected = [[-2, 0, -1], [-3, 0, -1]].map(([x, y, z]) => ({ x, y, z, t: slab(cellRay, [x, y, z], false) }));
  assert.deepEqual(traverseVoxelGrid(cellRay, negative, { tiePolicy: 'diagonal' }), expected);

  const cornerTouch = { x: 1, y: 1, z: 0, material: 37 };
  const cornerHit = { x: 1, y: 1, z: 1, material: 41 };
  const cornerWorld = field(4, 16, 4, [cornerTouch, cornerHit]);
  const throughCorner: VoxelRay = { origin: [0, 0, 0], direction: [2, 2, 2] };
  sameHit(demoPick(cornerWorld, throughCorner), { ...cornerHit, t: .25 }, 'picking skips cube touched only at a corner');
  sameHit(demoPick(cornerWorld, throughCorner, .25), { ...cornerTouch, t: .25 }, 'segment includes corner touch');
  const alongPlane: VoxelRay = { origin: [1, 1, .5], direction: [-2, 0, 0] };
  sameHit(demoPick(cornerWorld, alongPlane), { ...cornerHit, t: 0 }, 'parallel ray owns positive side of a shared plane');

  return {
    evidence: { rays: rays.length, segments: segments.length, curatedChecks: 11, solids: solids.length,
      hits: rays.filter(ray => demoPick(world, ray)).length, bounds: [width, side, depth] },
    dda: (ray: VoxelRay) => demoPick(world, ray),
    slabs: (ray: VoxelRay) => brute(ray, solids),
    rays,
  };
}
