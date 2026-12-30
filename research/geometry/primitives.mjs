import { z } from 'zod';
import { isModifier, expandedSize, planModifier } from './modifiers/transforms.mjs';
import { transitionIssue } from './loft/transition.mjs';
import { bounds, volume } from './csg/sets.mjs';
import { CHARACTER_LIMITS, characterShapeBounds } from '@voxkera/engine-recipe';
import { estimateSweep, voxelizeSweep, SWEEP_LIMITS } from '../e5/tapered-sweep.mjs';

export class GeometryIssue extends Error {
  constructor(path, code, message, data = {}) {
    super(message);
    this.issue = { path, code, message, ...data };
  }
}
export const fail = (...args) => {
  throw new GeometryIssue(...args);
};
export function checkLimit(value, limit, path, code) {
  if (!Number.isSafeInteger(value) || value > limit)
    fail(path, code, `Required ${value}, limit ${limit}`, { value, limit });
}
export const cell = z.int().min(-256).max(256);
export const point2 = z.tuple([cell, cell]);
const paint = {
  color: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  offset: z.tuple([cell, cell, cell]).default([0, 0, 0]),
};
const input = z.lazy(() => operation);
const count = z.int().min(1).max(32);
export const operation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mirror'), axis: z.enum(['x', 'y', 'z']), at: cell, input }),
  z.strictObject({
    kind: z.literal('linearArray'),
    step: z.tuple([cell, cell, cell]),
    count,
    input,
  }),
  z.strictObject({
    kind: z.literal('circularArray'),
    axis: z.enum(['x', 'y', 'z']),
    center: z.tuple([cell, cell, cell]),
    count,
    input,
  }),
  z.strictObject({ kind: z.literal('selected'), part: z.string().min(1).max(64) }),
  z.strictObject({
    kind: z.literal('csg'),
    op: z.enum(['union', 'difference', 'intersection']),
    left: z.lazy(() => operation),
    right: z.lazy(() => operation),
  }),
  z.strictObject({
    ...paint,
    kind: z.literal('sweep'),
    knots: z
      .array(z.tuple([z.number(), z.number(), z.number(), z.number()]))
      .min(2)
      .max(SWEEP_LIMITS.knots),
  }),
  z.strictObject({
    ...paint,
    kind: z.literal('extrude'),
    axis: z.enum(['x', 'y', 'z']),
    polygon: z.array(point2).min(3).max(64),
    interval: point2,
  }),
  z.strictObject({
    ...paint,
    kind: z.literal('loft'),
    axis: z.enum(['x', 'y', 'z']),
    sections: z
      .array(
        z.strictObject({
          at: cell,
          start: z.int().min(0).max(63),
          polygon: z.array(point2).min(3).max(64),
        }),
      )
      .min(2)
      .max(32),
  }),
  z.strictObject({
    ...paint,
    kind: z.literal('revolve'),
    axis: z.enum(['x', 'y', 'z']),
    center: z.tuple([cell, cell, cell]),
    profile: z.array(point2).min(3).max(64),
  }),
]);

// Integer coordinates keep orientation and inclusive edge tests exact.
function cross([ax, ay], [bx, by], [x, y]) {
  return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
}
function within([ax, ay], [bx, by], [x, y]) {
  return (x - ax) * (x - bx) <= 0 && (y - ay) * (y - by) <= 0;
}
function intersects(a, b, c, d) {
  const abC = cross(a, b, c),
    abD = cross(a, b, d),
    cdA = cross(c, d, a),
    cdB = cross(c, d, b);
  return (
    (abC * abD < 0 && cdA * cdB < 0) ||
    (!abC && within(a, b, c)) ||
    (!abD && within(a, b, d)) ||
    (!cdA && within(c, d, a)) ||
    (!cdB && within(c, d, b))
  );
}
export function checkPolygon(points, path) {
  const n = points.length;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i],
      b = points[(i + 1) % n],
      c = points[(i + 2) % n];
    if (a[0] === b[0] && a[1] === b[1])
      fail(path + '/' + i, 'ZeroEdge', 'Consecutive vertices must differ');
    if (!cross(a, b, c) && !within(a, c, b))
      fail(path + '/' + i, 'OverlappingEdges', 'Adjacent edges reverse direction');
    area += a[0] * b[1] - a[1] * b[0];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (intersects(a, b, points[j], points[(j + 1) % n]))
        fail(path + '/' + j, 'SelfIntersection', 'Profile intersects edge ' + i);
    }
  }
  if (!area) fail(path, 'ZeroArea', 'Profile has no area');
  return Math.sign(area);
}

export function containsPoint(polygon, point) {
  let inside = false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length],
      side = cross(a, b, point);
    if (side === 0 && within(a, b, point)) return true;
    if (a[1] > point[1] !== b[1] > point[1] && side > 0 === b[1] > a[1]) inside = !inside;
  }
  return inside;
}

function axisPoint(axis, u, v, d) {
  return axis === 'x' ? [d, u, v] : axis === 'y' ? [u, d, v] : [u, v, d];
}

// Cast a ray toward increasing radius. Compare squared distances after clearing
// the edge denominator. Non-negative radii make squaring order preserving.
// With the 256 grid limit even 2 * 256^2 * 512^2 is exact in a JS number.
function inProfile(profile, radiusSquared, height) {
  let inside = false;
  for (let i = 0; i < profile.length; i++) {
    const [a, y] = profile[i],
      [b, z] = profile[(i + 1) % profile.length];
    if (height < Math.min(y, z) || height > Math.max(y, z)) continue;
    if (y === z) {
      if (Math.min(a, b) ** 2 <= radiusSquared && radiusSquared <= Math.max(a, b) ** 2) return true;
      continue;
    }
    const edge = (a * (z - height) + b * (height - y)) ** 2;
    const sample = radiusSquared * (z - y) ** 2;
    if (edge === sample) return true;
    // Include both endpoints on the boundary but count shared vertices only once.
    if (height < Math.max(y, z) && edge > sample) inside = !inside;
  }
  return inside;
}

function revolve({ axis, center, profile }, path) {
  for (const [i, [r]] of profile.entries()) {
    if (r < 0)
      fail(path + '/profile/' + i + '/0', 'NegativeRadius', 'Radius must be non-negative', {
        value: r,
        min: 0,
      });
  }
  checkPolygon(profile, path + '/profile');
  const radius = Math.max(...profile.map((p) => p[0]));
  const heights = profile.map((p) => p[1]);
  const lo = Math.min(...heights),
    hi = Math.max(...heights);
  const position = (u, v, h) => axisPoint(axis, u, v, h).map((x, i) => x + center[i]);
  const candidates = (radius * 2 + 1) ** 2 * (hi - lo + 1);
  return {
    min: position(-radius, -radius, lo),
    max: position(radius, radius, hi),
    candidates,
    tests: candidates * profile.length,
    rasterize(put) {
      for (let u = -radius; u <= radius; u++)
        for (let v = -radius; v <= radius; v++) {
          const rr = u * u + v * v;
          if (rr > radius * radius) continue;
          for (let h = lo; h <= hi; h++) if (inProfile(profile, rr, h)) put(position(u, v, h));
        }
    },
  };
}

function extrude({ axis, polygon, interval: [start, end] }, path) {
  if (end < start) fail(path + '/interval', 'ReverseInterval', 'Expected ordered closed interval');
  checkPolygon(polygon, path + '/polygon');
  const xs = polygon.map((p) => p[0]),
    ys = polygon.map((p) => p[1]);
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs),
    y0 = Math.min(...ys),
    y1 = Math.max(...ys);
  const position = (u, v, d) => axisPoint(axis, u, v, d);
  const area = (x1 - x0 + 1) * (y1 - y0 + 1);
  return {
    min: position(x0, y0, start),
    max: position(x1, y1, end),
    candidates: area * (end - start + 1),
    tests: area * polygon.length,
    rasterize(put) {
      for (let u = x0; u <= x1; u++)
        for (let v = y0; v <= y1; v++)
          if (containsPoint(polygon, [u, v])) {
            for (let d = start; d <= end; d++) put(position(u, v, d));
          }
    },
  };
}
function sweep({ knots }, path) {
  const source = { prototypeVersion: 1, kind: 'tapered-sweep', knots };
  function checked(r) {
    if (!r.ok) {
      const e = r.errors[0];
      fail(path + e.path, e.code, e.message);
    }
    return r;
  }
  const estimate = checked(estimateSweep(source));
  return {
    min: estimate.min,
    max: estimate.max,
    candidates: estimate.candidateCells,
    tests: estimate.distanceTestsUpperBound,
    rasterize(put) {
      for (const point of checked(voxelizeSweep(source)).cells) put(point);
    },
  };
}

function loft({ axis, sections }, path) {
  const n = sections[0].polygon.length;
  let winding;
  const rings = sections.map(({ at, polygon, start }, i) => {
    const where = path + '/sections/' + i;
    if (i && at <= sections[i - 1].at)
      fail(where + '/at', 'SectionOrder', 'Positions must strictly increase', {
        previous: sections[i - 1].at,
        value: at,
      });
    if (polygon.length !== n)
      fail(where + '/polygon', 'VertexCount', 'Section vertex counts differ', {
        expected: n,
        value: polygon.length,
      });
    if (start >= n)
      fail(where + '/start', 'StartIndex', 'Missing start vertex', { value: start, limit: n - 1 });
    const direction = checkPolygon(polygon, where + '/polygon');
    winding ??= direction;
    if (direction !== winding) fail(where + '/polygon', 'ReversedSection', 'Inconsistent winding');
    return [...polygon.slice(start), ...polygon.slice(0, start)];
  });
  const first = sections[0].at,
    last = sections.at(-1).at;
  if (rings.every((r) => r.every(([x, y], i) => x === rings[0][i][0] && y === rings[0][i][1])))
    return extrude({ axis, polygon: rings[0], interval: [first, last] }, path);

  const points = rings.flat(),
    xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const x0 = Math.min(...xs),
    x1 = Math.max(...xs),
    y0 = Math.min(...ys),
    y1 = Math.max(...ys);
  const candidates = (x1 - x0 + 1) * (y1 - y0 + 1) * (last - first + 1);
  const transitionTests = (sections.length - 1) * n * (n - 1);
  return {
    min: axisPoint(axis, x0, y0, first),
    max: axisPoint(axis, x1, y1, last),
    candidates,
    tests: candidates * n + transitionTests,
    validate() {
      for (let i = 1; i < sections.length; i++) {
        const issue = transitionIssue(rings[i - 1], rings[i]);
        if (!issue) continue;
        const index = (j) => (sections[i].start + j) % n;
        const edge = index(issue.edge);
        fail(
          path + '/sections/' + i + '/polygon/' + edge,
          issue.code,
          'Invalid interpolated contour',
          {
            from: i - 1,
            to: i,
            edge,
            ...(issue.vertex === undefined ? {} : { vertex: index(issue.vertex) }),
          },
        );
      }
    },
    rasterize(put) {
      for (let i = 1; i < sections.length; i++) {
        const left = sections[i - 1].at,
          span = sections[i].at - left;
        // Clear the common denominator instead of rounding interpolated
        // vertices. Emit shared end layers once.
        for (let t = i === 1 ? 0 : 1; t <= span; t++) {
          const ring = rings[i - 1].map((a, j) =>
            a.map((v, k) => v * (span - t) + rings[i][j][k] * t),
          );
          for (let u = x0; u <= x1; u++)
            for (let v = y0; v <= y1; v++) {
              if (containsPoint(ring, [u * span, v * span])) put(axisPoint(axis, u, v, left + t));
            }
        }
      }
    },
  };
}

const planners = { sweep, extrude, revolve, loft };
// Guard the raw JSON before Zod follows recursive operands. Root depth is one.
// Both limits apply to the whole edit, including repeated leaves.
export function checkTree(operations, part) {
  checkLimit(operations.length, 32, '/operations', 'OperationLimit');
  let nodes = 0;
  function visit(op, path, depth) {
    checkLimit(depth, 8, path, 'DepthLimit');
    checkLimit(++nodes, 32, path, 'NodeLimit');
    if (typeof op?.part === 'string' && op.part !== part)
      fail(path + '/part', 'CrossPart', 'Operands must belong to the selected rigid part', {
        expected: part,
        value: op.part,
      });
    if (op?.kind === 'selected' && depth === 1)
      fail(path, 'InvalidOperand', 'selected requires a CSG or modifier parent');
    if (isModifier(op)) visit(op.input, path + '/input', depth + 1);
    if (op?.kind === 'csg') {
      visit(op.left, path + '/left', depth + 1);
      visit(op.right, path + '/right', depth + 1);
    }
  }
  operations.forEach((op, i) => visit(op, '/operations/' + i, 1));
}

function selectionPlan(shapes) {
  let box = null,
    candidates = 0;
  for (const shape of shapes) {
    const extent = characterShapeBounds(shape);
    candidates += volume(extent);
    if (volume(extent)) box = bounds('union', box, extent);
  }
  return { box, candidates, tests: candidates };
}

export function planOperations(
  operations,
  palette,
  selected = [],
  limit = CHARACTER_LIMITS.voxels,
) {
  const totals = { candidates: 0, tests: 0 };
  const expandedNodes = expandedSize(operations, checkLimit);
  const checks = [];
  const tree = [];
  function plan(op, path, nested = false) {
    let step;
    if (isModifier(op)) {
      step = planModifier(op, plan(op.input, path + '/input', true), path, fail);
    } else if (op.kind === 'csg') {
      const left = plan(op.left, path + '/left', true),
        right = plan(op.right, path + '/right', true);
      const box = bounds(op.op, left.box, right.box);
      const candidates = volume(box);
      const capacity =
        op.op === 'union'
          ? left.capacity + right.capacity
          : op.op === 'difference'
            ? left.capacity
            : Math.min(left.capacity, right.capacity);
      step = {
        box,
        left,
        right,
        candidates,
        capacity: Math.min(candidates, capacity),
        tests: left.capacity + right.capacity + candidates,
      };
    } else if (op.kind === 'selected') {
      step = selectionPlan(selected);
    } else {
      if (!palette.some((p) => p.id === op.color))
        fail(path + '/color', 'UnknownColor', 'Material missing from source palette');
      step = planners[op.kind](op, path);
      const shift = (p) => p.map((v, j) => v + op.offset[j]);
      step.box = { min: shift(step.min), max: shift(step.max) };
      for (let j = 0; j < 3; j++)
        if (step.box.min[j] < -256 || step.box.max[j] > 256)
          fail(path + '/offset/' + j, 'Bounds', 'Translated extent exceeds V1 coordinates');
      if (step.validate) checks.push(step.validate);
    }
    step.capacity ??= step.candidates;
    totals.candidates += step.candidates;
    totals.tests += step.tests;
    checkLimit(totals.candidates, CHARACTER_LIMITS.candidateCells, path, 'CandidateBudget');
    checkLimit(totals.tests, SWEEP_LIMITS.distanceTests, path, 'WorkBudget');
    if (nested || op.kind === 'csg' || isModifier(op)) {
      checkLimit(step.capacity, limit, path, 'IntermediateVoxelBudget');
      tree.push({
        path,
        kind: op.kind,
        ...(op.op ? { op: op.op } : {}),
        ...(op.color ? { color: op.color } : {}),
        ...(step.copies ? { copies: step.copies.length } : {}),
        box: step.box,
        candidates: step.candidates,
        tests: step.tests,
        capacity: step.capacity,
      });
    }
    return { ...step, op, path };
  }
  const steps = operations.map((op, i) => plan(op, '/operations/' + i));
  for (const check of checks) check();
  if (expandedNodes) {
    totals.expandedNodes = expandedNodes;
    totals.operationNodes = tree;
  } else if (tree.length) totals.csgNodes = tree;
  return { totals, steps };
}
