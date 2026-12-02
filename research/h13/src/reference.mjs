import { DIMENSIONS, TOLERANCES } from './fixture.mjs';

// Cox-de Boor basis recurrence in float64, followed by a weighted sum of control points.
export function basisReference(curve, params) {
  const { knots, controls, controlCount, degree } = curve;
  const result = new Float64Array(params.length * DIMENSIONS);
  const basis = new Float64Array(knots.length - 1);
  for (let point = 0; point < params.length; point++) {
    const u = params[point];
    if (u === knots[controlCount]) {
      result.set(controls.subarray((controlCount - 1) * DIMENSIONS), point * DIMENSIONS);
      continue;
    }
    for (let i = 0; i < basis.length; i++) basis[i] = Number(knots[i] <= u && u < knots[i + 1]);
    for (let order = 1; order <= degree; order++) {
      for (let i = 0; i < basis.length - order; i++) {
        const left = knots[i + order] - knots[i];
        const right = knots[i + order + 1] - knots[i + 1];
        basis[i] = (left ? (u - knots[i]) / left * basis[i] : 0) +
          (right ? (knots[i + order + 1] - u) / right * basis[i + 1] : 0);
      }
    }
    let partition = 0;
    for (let i = 0; i < controlCount; i++) {
      partition += basis[i];
      for (let axis = 0; axis < DIMENSIONS; axis++) {
        result[point * DIMENSIONS + axis] += basis[i] * controls[i * DIMENSIONS + axis];
      }
    }
    if (Math.abs(partition - 1) > 1e-12) throw new Error(`Invalid reference basis at u=${u}`);
  }
  return result;
}

export function inspect(actual, expected, length, precision) {
  const { absolute, relative } = TOLERANCES[precision];
  let maxAbs = 0;
  let maxRatio = 0;
  for (let index = 0; index < length; index++) {
    const error = Math.abs(actual[index] - expected[index]);
    const scale = absolute + relative * Math.abs(expected[index]);
    const ratio = error / scale;
    if (!Number.isFinite(error) || ratio > 1) {
      throw new Error(`Coordinate ${index} in ${precision} failed: ${actual[index]} vs ${expected[index]} (limit ${scale})`);
    }
    maxAbs = Math.max(maxAbs, error);
    maxRatio = Math.max(maxRatio, ratio);
  }
  return { maxAbs, maxRatio, compared: length };
}
