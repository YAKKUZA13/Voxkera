import { f64, ref, SharedArray, struct, type Struct } from '@arv/threads';
import { numericLoop, type Sample } from './model.js';
import { applyOpaque } from './opaque.mjs';
import { inspectRaw } from './raw.mjs';

const Row = struct({ value: f64, step: f64 });
type Row = Struct<typeof Row>;
const Link = struct({ child: ref<Row>() });
type Link = Struct<typeof Link>;

export function readFields(rows: SharedArray<Row>, count: number, passes: number) {
  let result = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) result += rows[i].value;
  }
  return result;
}

export function writeFields(rows: SharedArray<Row>, count: number, passes: number, seed: number) {
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) rows[i].value = ((i + pass + seed) & 1023) / 8;
  }
  return 0;
}

export function walkRows(rows: SharedArray<Row>, count: number, passes: number) {
  let result = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) {
      const row = rows[i];
      row.value += row.step;
      result += row.value;
    }
  }
  return result;
}

export function readNested(links: SharedArray<Link>, count: number, passes: number) {
  let result = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) result += links[i].child!.value;
  }
  return result;
}

function applyTyped(row: Row) {
  row.value += row.step;
  return row.value;
}

export function callTyped(rows: SharedArray<Row>, count: number, passes: number) {
  let result = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) result += applyTyped(rows[i]);
  }
  return result;
}

export function callBoxed(rows: SharedArray<Row>, count: number, passes: number) {
  let result = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) result += applyOpaque(rows[i]);
  }
  return result;
}

export function readNumbers(numbers: SharedArray<number>, count: number, passes: number) {
  let result = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) result += numbers[i];
  }
  return result;
}

export function create(capacity: number) {
  const rows = new SharedArray(Row, capacity);
  const links = new SharedArray(Link, capacity);
  const numbers = new SharedArray(Number, capacity);
  for (let i = 0; i < capacity; i++) links[i].child = rows[i];

  rows[0].value = 11.25;
  rows[0].step = -2.125;
  rows[1].value = 38.125;
  rows[capacity - 1].step = 5.75;
  numbers[0] = 17.625;
  numbers[capacity - 1] = -6.25;
  const raw = inspectRaw(rows, links, numbers, capacity);
  const row = (raw.rows >> 3) + 1;
  const number = raw.numbers >> 3;
  if (raw.floats[row] !== 11.25 || raw.floats[row + 1] !== -2.125 || raw.floats[row + 3] !== 38.125 ||
      raw.floats[row + 3 * (capacity - 1) + 1] !== 5.75 ||
      raw.floats[number] !== 17.625 || raw.floats[number + capacity - 1] !== -6.25) {
    throw new Error('Fixture field offsets differ from the manual TypedArray layout');
  }
  return {
    raw,
    compute: ({ workload, count, passes, seed }: Sample) => {
      switch (workload) {
        case 'read': return readFields(rows, count, passes);
        case 'write': return writeFields(rows, count, passes, seed);
        case 'walk': return walkRows(rows, count, passes);
        case 'nested': return readNested(links, count, passes);
        case 'typed-call': return callTyped(rows, count, passes);
        case 'boxed-call': return callBoxed(rows, count, passes);
        case 'numbers': return readNumbers(numbers, count, passes);
        case 'numeric': return numericLoop(count, passes, seed);
      }
    },
  };
}
