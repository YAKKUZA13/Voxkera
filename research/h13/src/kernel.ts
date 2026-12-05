const DIMENSIONS = 3;
const MAX_DEGREE = 5;

export function makeEvaluator(round: (value: number) => number) {
  const scratch = new Float64Array((MAX_DEGREE + 1) * DIMENSIONS);
  return (
    knots: Float32Array, controls: Float32Array, params: Float32Array,
    output: Float32Array | Float64Array, degree: number, lo: number, hi: number,
  ) => {
    const last = controls.length / DIMENSIONS - 1;
    for (let i = lo; i < hi; i++) {
      const u = params[i];
      let span = degree;
      while (span < last && u >= knots[span + 1]) span++;
      for (let j = 0; j <= degree; j++) {
        const base = (span - degree + j) * DIMENSIONS;
        for (let axis = 0; axis < DIMENSIONS; axis++) scratch[j * DIMENSIONS + axis] = controls[base + axis];
      }
      for (let order = 1; order <= degree; order++) {
        for (let j = degree; j >= order; j--) {
          const left = knots[span - degree + j];
          const distance = round(knots[span + 1 + j - order] - left);
          const alpha = distance === 0 ? 0 : round(round(u - left) / distance);
          const inverse = round(1 - alpha);
          for (let axis = 0; axis < DIMENSIONS; axis++) {
            const index = j * DIMENSIONS + axis;
            scratch[index] = round(round(inverse * scratch[index - DIMENSIONS]) + round(alpha * scratch[index]));
          }
        }
      }
      for (let axis = 0; axis < DIMENSIONS; axis++) output[i * DIMENSIONS + axis] = scratch[degree * DIMENSIONS + axis];
    }
  };
}
