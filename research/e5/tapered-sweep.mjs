// Private E5 spike: union of linearly varying balls over a piecewise-linear path.
// Not a CharacterRecipeV1 shape or a public package export.
export const SWEEP_LIMITS = Object.freeze({ knots: 32, coordinate: 128, radius: 32, candidateCells: 250000, distanceTests: 2000000, voxels: 100000 });
const reject = (path, code, message) => ({ ok: false, errors: [{ path, code, message }] });
function checked(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return reject('/', 'InvalidSource', 'Expected a private sweep object');
  if (Object.keys(input).some(key => !['prototypeVersion', 'kind', 'knots', 'budget'].includes(key))) return reject('/', 'UnknownField', 'Unsupported prototype field');
  if (input.prototypeVersion !== 1 || input.kind !== 'tapered-sweep') return reject('/', 'UnsupportedPrototype', 'Expected private tapered-sweep prototype version 1');
  if (!Array.isArray(input.knots) || input.knots.length < 2 || input.knots.length > SWEEP_LIMITS.knots) return reject('/knots', 'KnotLimit', 'Provide 2..32 knots');
  for (const [i, knot] of input.knots.entries()) {
    if (!Array.isArray(knot) || knot.length !== 4 || !knot.every(Number.isFinite)) return reject(`/knots/${i}`, 'InvalidKnot', 'Expected finite [x,y,z,radius]');
    if (knot.slice(0, 3).some(value => Math.abs(value) > SWEEP_LIMITS.coordinate) || knot[3] <= 0 || knot[3] > SWEEP_LIMITS.radius) return reject(`/knots/${i}`, 'KnotBounds', 'Coordinates ±128, radius in (0,32]');
    if (i && knot.slice(0, 3).every((value, axis) => value === input.knots[i - 1][axis])) return reject(`/knots/${i}`, 'DegenerateSegment', 'Consecutive knot positions must differ');
  }
  const budget = { candidateCells: SWEEP_LIMITS.candidateCells, distanceTests: SWEEP_LIMITS.distanceTests, voxels: SWEEP_LIMITS.voxels };
  if (input.budget !== undefined) {
    if (!input.budget || typeof input.budget !== 'object' || Array.isArray(input.budget)) return reject('/budget', 'InvalidBudget', 'Expected a budget object');
    for (const [key, value] of Object.entries(input.budget)) {
      if (!Object.hasOwn(budget, key) || !Number.isSafeInteger(value) || value < 1 || value > SWEEP_LIMITS[key]) return reject(`/budget/${key}`, 'InvalidBudget', 'Budget can only tighten host limits');
      budget[key] = value;
    }
  }
  return { ok: true, knots: structuredClone(input.knots), budget };
}
export function estimateSweep(input) {
  const checkedInput = checked(input); if (!checkedInput.ok) return checkedInput;
  const { knots, budget } = checkedInput;
  const min = [0, 1, 2].map(axis => Math.floor(Math.min(...knots.map(knot => knot[axis] - knot[3]))));
  const max = [0, 1, 2].map(axis => Math.ceil(Math.max(...knots.map(knot => knot[axis] + knot[3]))));
  const candidateCells = min.reduce((product, value, axis) => product * (max[axis] - value + 1), 1);
  const distanceTestsUpperBound = candidateCells * (knots.length - 1);
  if (!Number.isSafeInteger(candidateCells) || candidateCells > budget.candidateCells) return reject('/budget/candidateCells', 'CandidateBudget', 'Conservative AABB exceeds candidate-cell budget before enumeration');
  if (!Number.isSafeInteger(distanceTestsUpperBound) || distanceTestsUpperBound > budget.distanceTests) return reject('/budget/distanceTests', 'DistanceBudget', 'Worst-case segment tests exceed budget before enumeration');
  return { ok: true, knots, budget, min, max, candidateCells, distanceTestsUpperBound };
}

/** Exact minimum of |p-a-t*d|²-(r0+t*dr)² on [0,1]. Spherical caps, inclusive 1e-10 boundary. */
export function containsSweepPoint(point, knots) {
  for (let i = 0; i < knots.length - 1; i++) if (inside(point[0], point[1], point[2], knots[i], knots[i + 1])) return true;
  return false;
}
function inside(x, y, z, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], dr = b[3] - a[3];
  const wx = x - a[0], wy = y - a[1], wz = z - a[2], epsilon = 1e-10;
  if (wx * wx + wy * wy + wz * wz - a[3] ** 2 <= epsilon) return true;
  if ((x - b[0]) ** 2 + (y - b[1]) ** 2 + (z - b[2]) ** 2 - b[3] ** 2 <= epsilon) return true;
  const coefficient = dx * dx + dy * dy + dz * dz - dr * dr;
  if (coefficient <= 0) return false; // Concave/linear quadratic attains minimum at an endpoint.
  const t = (wx * dx + wy * dy + wz * dz + a[3] * dr) / coefficient;
  if (t <= 0 || t >= 1) return false;
  return (wx - t * dx) ** 2 + (wy - t * dy) ** 2 + (wz - t * dz) ** 2 - (a[3] + t * dr) ** 2 <= epsilon;
}
export function voxelizeSweep(input) {
  const estimate = estimateSweep(input); if (!estimate.ok) return estimate;
  const { knots, min, max, budget } = estimate, cells = []; let distanceTests = 0;
  for (let x = min[0]; x <= max[0]; x++) for (let y = min[1]; y <= max[1]; y++) for (let z = min[2]; z <= max[2]; z++) {
    for (let segment = 0; segment < knots.length - 1; segment++) {
      distanceTests++;
      if (inside(x, y, z, knots[segment], knots[segment + 1])) {
        if (cells.length >= budget.voxels) return reject('/budget/voxels', 'VoxelBudget', 'Occupied-cell budget exceeded; no partial result returned');
        cells.push([x, y, z]); break;
      }
    }
  }
  if (!cells.length) return reject('/knots', 'EmptyGeometry', 'No integer voxel centers are occupied; use a larger radius or another grid');
  return { ok: true, cells, work: { min, max, candidateCells: estimate.candidateCells, distanceTestsUpperBound: estimate.distanceTestsUpperBound, distanceTests, voxels: cells.length } };
}
