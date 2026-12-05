const attach = (sab, arv) => ({ sab: `export function probe() {\n${sab}\n}\n`, arv: `${arv}\n` });
const shared = (imports, body) => `import { ${imports} } from '@arv/threads';\nexport function probe() {\n${body}\n}`;
const publishSab = replacement => `  const source = new Int32Array(new SharedArrayBuffer(4));
  source[0] = 7;
  const alias = source;
  const published = new Int32Array(source.buffer);
  ${replacement}
  return published[0];`;
const publishArv = replacement => shared('share', `  const source = { step: 7 };
  const alias = source;
  const published = share(source);
  ${replacement}
  return published.step;`);
const versionSab = expression => `  const ready = new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(ready, 0, ${expression});
  return Atomics.load(ready, 0);`;
const versionArv = expression => `import { atomic, i32, struct } from '@arv/threads';
const Flag = struct({ ready: i32 });
export function probe() {
  const flag = new Flag();
  atomic.store(flag, 'ready', ${expression});
  return atomic.load(flag, 'ready');
}`;

export const cases = [
  { id: 'publish-control', expected: 7, control: true, source: attach(publishSab(''), publishArv('')) },
  { id: 'source-after-publish', expected: 7, source: attach(publishSab('source[0] = 8;'), publishArv('source.step = 8;')) },
  { id: 'alias-after-publish', expected: 7, source: attach(publishSab('alias[0] = 8;'), publishArv('alias.step = 8;')) },
  { id: 'wrong-type', expected: 7, source: attach('  const step: number = "7";\n  return step;',
    'export function probe() {\n  const step: number = "7";\n  return step;\n}') },
  { id: 'fractional-version', expected: 7.5, source: attach(versionSab('7.5'), versionArv('7.5')) },
  { id: 'version-control', expected: 7, control: true, source: attach(versionSab('7'), versionArv('7')) },
  { id: 'off-by-one', expected: 7, source: attach(
    '  const data = new Float64Array(new SharedArrayBuffer(16));\n  data[2] = 7;\n  return data[1];',
    shared('SharedArray', '  const data = new SharedArray(Number, 2);\n  data[2] = 7;\n  return data[1];')) },
  { id: 'wrong-field', expected: 7, source: attach(
    '  const row = new Float64Array(new SharedArrayBuffer(16));\n  row[0] = 7;\n  return row[1];',
    `import { f64, struct } from '@arv/threads';
const Row = struct({ x: f64, y: f64 });
export function probe() {
  const row = new Row();
  row.x = 7;
  return row.y;
}`) },
  { id: 'missing-publication', expected: 2, source: attach(
    `  const ready = new Int32Array(new SharedArrayBuffer(8));
  Atomics.store(ready, 0, 1);
  return Atomics.load(ready, 0) + Atomics.load(ready, 1);`,
    `import { atomic, i32, struct } from '@arv/threads';
const Flags = struct({ left: i32, right: i32 });
export function probe() {
  const flags = new Flags();
  atomic.store(flags, 'left', 1);
  return atomic.load(flags, 'left') + atomic.load(flags, 'right');
}`) },
  { id: 'lost-update', expected: 2, source: attach(
    `  const total = new Int32Array(new SharedArrayBuffer(4));
  const readA = Atomics.load(total, 0);
  const readB = Atomics.load(total, 0);
  Atomics.store(total, 0, readA + 1);
  Atomics.store(total, 0, readB + 1);
  return Atomics.load(total, 0);`,
    `import { atomic, i32, struct } from '@arv/threads';
const Counter = struct({ total: i32 });
export function probe() {
  const counter = new Counter();
  const readA = atomic.load(counter, 'total');
  const readB = atomic.load(counter, 'total');
  atomic.store(counter, 'total', (readA + 1) | 0);
  atomic.store(counter, 'total', (readB + 1) | 0);
  return atomic.load(counter, 'total');
}`) },
];
