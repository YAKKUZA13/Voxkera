export function create(count: number) {
  return new Float64Array(new SharedArrayBuffer(count * 32));
}

export function reset(rows: Float64Array, input: Float64Array) {
  rows.set(input);
}

export function snapshot(rows: Float64Array) {
  return rows;
}

export function read(rows: Float64Array, count: number, passes: number) {
  let total = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) total += rows[4 * i];
  }
  return total;
}

export function write(rows: Float64Array, count: number, passes: number, seed: number) {
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) rows[4 * i] = ((i + pass + seed) & 1023) / 8;
  }
  return 0;
}

export function walk(rows: Float64Array, count: number, passes: number) {
  let total = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const row = 4 * i;
      rows[row] += rows[row + 2];
      total += rows[row];
    }
  }
  return total;
}

export function position(rows: Float64Array, count: number, passes: number) {
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const row = 4 * i;
      rows[row] += rows[row + 2] * (1 / 64);
      rows[row + 1] += rows[row + 3] * (1 / 64);
    }
  }
  return 0;
}
