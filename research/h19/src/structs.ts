import '@arv/structs';

shared struct Row {
  x: number = 0;
  y: number = 0;
  vx: number = 0;
  vy: number = 0;
}

type Rows = SharedArray<Row>;

export function create(count: number): Rows {
  const rows = new SharedArray<Row>(count);
  for (let i = 0; i < count; i++) rows[i] = new Row();
  return rows;
}

export function reset(rows: Rows, input: Float64Array) {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    row.x = input[i * 4];
    row.y = input[i * 4 + 1];
    row.vx = input[i * 4 + 2];
    row.vy = input[i * 4 + 3];
  }
}

export function snapshot(rows: Rows) {
  const values = new Float64Array(rows.length * 4);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    values[i * 4] = row.x;
    values[i * 4 + 1] = row.y;
    values[i * 4 + 2] = row.vx;
    values[i * 4 + 3] = row.vy;
  }
  return values;
}

export function read(rows: Rows, count: number, passes: number) {
  let total = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const row = rows[i];
      total += row.x;
    }
  }
  return total;
}

export function write(rows: Rows, count: number, passes: number, seed: number) {
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const row = rows[i];
      row.x = ((i + pass + seed) & 1023) / 8;
    }
  }
  return 0;
}

export function walk(rows: Rows, count: number, passes: number) {
  let total = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const row = rows[i];
      row.x += row.vx;
      total += row.x;
    }
  }
  return total;
}

export function position(rows: Rows, count: number, passes: number) {
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const row = rows[i];
      row.x += row.vx * (1 / 64);
      row.y += row.vy * (1 / 64);
    }
  }
  return 0;
}
