import assert from 'node:assert/strict';
import { SpatialHashXZ } from '@voxkera/engine-terrain';
import { pickingCases } from '../v16/picking.ts';
import { fail } from './comparison.mjs';

export const spatialId = 'spatial-hash-xz-broadphase/v1';
export const pickingId = 'terrain-voxel-picking/v1';
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export function rng(seed) {
  let bits = seed >>> 0;
  return () => {
    bits = (Math.imul(bits, 1664525) + 1013904223) >>> 0;
    return bits / 2 ** 32;
  };
}

function fixture(seed, steps) {
  const next = rng(seed);
  const position = () => Math.floor(next() * 161 - 80) / 4;
  const radius = () => Math.floor(next() * 21) / 4;
  const operations = [
    { type: 'insert', item: { id: 'B', x: -4, z: 8, radius: 0 } },
    { type: 'insert', item: { id: 'A', x: -4, z: 8, radius: 0 } },
    { type: 'query', x: -4, z: 8, radius: 0 },
    { type: 'query', x: -4.25, z: 8, radius: 0.25 },
    { type: 'insert', item: { id: 'A', x: 8, z: -16, radius: 0 } },
    { type: 'query', x: -4, z: 8, radius: 0 },
  ];
  for (let step = 0; step < steps; step++) {
    const id = `id-${Math.floor(next() * 25)}`;
    const op = next();
    if (op < 0.4) operations.push({ type: 'insert', item: { id, x: position(), z: position(), radius: radius() } });
    else if (op < 0.6) operations.push({ type: 'remove', id });
    else if (op < 0.98) operations.push({ type: 'query', x: position(), z: position(), radius: radius() });
    else operations.push({ type: 'clear' });
  }
  return operations;
}

function sharedCell(a, b, step) {
  return ['x', 'z'].every(axis => {
    const firstBinA = Math.floor((a[axis] - a.radius) / step);
    const firstBinB = Math.floor((b[axis] - b.radius) / step);
    const lastBinA = Math.floor((a[axis] + a.radius) / step);
    const lastBinB = Math.floor((b[axis] + b.radius) / step);
    return Math.max(firstBinA, firstBinB) <= Math.min(lastBinA, lastBinB);
  });
}

function containsHit(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z) <= a.radius + b.radius;
}

export function spatialCase(seed, steps, cellSize) {
  const index = new SpatialHashXZ(cellSize);
  const reference = new Map();
  const observations = [];
  for (const [step, operation] of fixture(seed, steps).entries()) {
    if (operation.type === 'insert') {
      const item = { ...operation.item };
      index.insert(item);
      reference.set(item.id, { ...item });
      item.x += 1;
    } else if (operation.type === 'remove') {
      assert.equal(index.remove(operation.id), reference.delete(operation.id));
    } else if (operation.type === 'clear') {
      index.clear();
      reference.clear();
    } else {
      const candidates = Array.from(reference.values()).filter(item => sharedCell(item, operation, cellSize)).sort(byId);
      const actual = index.query(operation.x, operation.z, operation.radius);
      assert.deepEqual(actual, candidates, JSON.stringify({ seed, step, operation }));
      const trueHits = Array.from(reference.values()).filter(item => containsHit(item, operation));
      const ids = new Set(actual.map(item => item.id));
      for (const hit of trueHits) assert.ok(ids.has(hit.id), `False negative at operation ${step}`);
      observations.push({ step, x: operation.x, z: operation.z, radius: operation.radius, ids: Array.from(ids), trueHits: trueHits.length });
    }
    assert.equal(index.size, reference.size);
    assert.deepEqual(index.all(), Array.from(reference.values()).sort(byId));
  }
  return observations;
}

export function spatialBudgetChecks() {
  const index = new SpatialHashXZ(4, { maxItems: 2, maxCellsPerOperation: 4, maxReferences: 4 });
  const a = { id: 'a', x: -1, z: -1, radius: 0 };
  const b = { id: 'b', x: 16, z: 16, radius: 0.5 };
  index.insert(a);
  for (const item of [{ ...a, radius: 1e6 }, { ...a, x: NaN }, { ...a, radius: -1 }, { id: '', x: 0, z: 0, radius: 1 }]) {
    assert.throws(() => index.insert(item), RangeError);
    assert.deepEqual(index.all(), [a]);
  }
  assert.throws(() => index.insert(b), /reference budget/);
  assert.deepEqual(index.all(), [a]);
  index.insert({ ...b, x: 18, z: 18, radius: 0 });
  assert.throws(() => index.insert({ ...a, id: 'c' }), /item budget/);
  assert.equal(index.size, 2);
  assert.throws(() => index.query(Infinity, 0, 0), RangeError);
  assert.deepEqual(index.all(), [a, { ...b, x: 18, z: 18, radius: 0 }]);
  assert.throws(() => new SpatialHashXZ(0), RangeError);
  return 8;
}

export function pickingCase(seed) {
  // The V16 replay already compares individual unit-voxel slab intersections,
  // finite supercover segments, signed bounds and world edits against DDA.
  const result = pickingCases(rng(seed));
  const rows = result.rays.map(ray => {
    const actual = result.dda(ray), reference = result.slabs(ray);
    if (!actual || !reference) {
      if (actual !== reference) fail('picking-hit', { seed, ray, actual, reference });
      return null;
    }
    if (!['x', 'y', 'z', 'material'].every(key => actual[key] === reference[key]) || Math.abs(actual.t - reference.t) > 1e-9) {
      fail('picking-hit', { seed, ray, actual, reference });
    }
    return actual.t - reference.t;
  });
  return { ...result.evidence, maxAbsoluteRayTError: Math.max(...rows.filter(value => value !== null).map(Math.abs)) };
}
