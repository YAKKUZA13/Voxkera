export const modes = ['objects', 'typed', 'structs', 'arv'];
export const workloads = ['read', 'write', 'walk', 'position'];
export const seed = 42;
export const sizes = [[16, 8192], [1024, 128], [65536, 2]];
export const smokeSizes = [[16, 8], [1024, 2]];
export const blocks = 7;
export const samples = 5;
export const warmups = 3;

export function makeInput(capacity, { workload, seed }) {
  const values = new Float64Array(4 * capacity);
  let state = seed;
  function next() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state & 0xffff) - 0x8000;
  }
  for (let i = 0; i < capacity; i++) {
    const j = 4 * i;
    values[j] = next() / 16;
    values[j + 1] = next() / 16;
    values[j + 2] = next() / 256;
    values[j + 3] = next() / 256;
    if (workload !== 'position') {
      values[j] = ((((Math.imul(i + 1, 0x9e3779b9) ^ seed) >>> 16) & 1023) - 512) / 16;
      values[j + 2] = (((Math.imul(i + 7, 0x85ebca6b) ^ seed) & 31) + 1) / 16;
    }
  }
  return values;
}

export function oracle(input, { workload, count, passes, seed }) {
  const expected = new Float64Array(input);
  let total = 0;
  for (let i = 0; i < count; i++) {
    const j = 4 * i;
    const x = input[j];
    const vx = input[j + 2];
    switch (workload) {
      case 'read':
        total += x * passes;
        break;
      case 'write':
        if (passes) expected[j] = ((i + passes - 1 + seed) & 1023) / 8;
        break;
      case 'walk':
        expected[j] = x + vx * passes;
        total += x * passes + vx * (passes * (passes + 1) / 2);
        break;
      case 'position':
        expected[j] = x + vx * (passes / 64);
        expected[j + 1] = input[j + 1] + input[j + 3] * (passes / 64);
        break;
      default:
        throw new Error('Unknown workload ' + workload);
    }
  }
  return { expected, total };
}

export function checkSnapshot(actual, expected) {
  if (actual.length !== expected.length) throw new Error('Snapshot length mismatch');
  const bytes = new DataView(actual.buffer, actual.byteOffset, actual.byteLength);
  let digest = 0x811c9dc5;
  for (let i = 0; i < expected.length; i++) {
    if (!Object.is(actual[i], expected[i])) {
      throw new Error(`Row ${i >> 2}, field ${i & 3}: ${actual[i]} instead of ${expected[i]}`);
    }
    const offset = i * 8;
    digest = Math.imul(digest ^ bytes.getUint32(offset, true), 0x01000193);
    digest = Math.imul(digest ^ bytes.getUint32(offset + 4, true), 0x01000193);
  }
  return (digest >>> 0).toString(16).padStart(8, '0');
}

export function shuffled(items, seed) {
  const order = [...items];
  for (let i = order.length - 1; i > 0; i--) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function gates(capacity) {
  return workloads.flatMap(workload => [
    { workload, count: 0, passes: 3, seed: -1 },
    { workload, count: 7, passes: 0, seed: 1 },
    { workload, count: 1, passes: 1, seed: -1024 },
    { workload, count: Math.min(capacity - 1, 31), passes: 5, seed: 1023 },
  ]);
}
