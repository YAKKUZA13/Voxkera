export const seed = 42;
export const blockWords = 4096;
const weight = index => index + 1;
const valueAt = index => Math.imul(index + seed, 0x9e3779b9) >>> 2;

export function fill(data) {
  for (let i = 0; i < data.length; i++) data[i] = valueAt(i);
}

export function makeNested(words) {
  const blocks = [];
  for (let offset = 0; offset < words; offset += blockWords) {
    const values = new Array(Math.min(blockWords, words - offset));
    for (let i = 0; i < values.length; i++) values[i] = valueAt(offset + i);
    blocks.push({ offset, values });
  }
  return { blocks };
}

export function pack(nested, target) {
  for (const { offset, values } of nested.blocks) target.set(values, offset);
}

export function expected(words, read) {
  let sum = 0;
  let xor = 0;
  if (read === 'probe') {
    for (let i = 0; i < 9; i++) {
      const index = Math.floor(i * (words - 1) / 8);
      sum = (sum + valueAt(index)) | 0;
      xor ^= Math.imul(valueAt(index), weight(index));
    }
  } else {
    for (let i = 0; i < words; i++) {
      const value = valueAt(i);
      sum = (sum + value) | 0;
      xor ^= Math.imul(value, weight(i));
    }
  }
  const first = valueAt(0);
  return sequence => [(sum - first + sequence) >>> 0, (xor ^ first ^ sequence) >>> 0];
}

function probe(data) {
  let sum = 0;
  let xor = 0;
  for (let i = 0; i < 9; i++) {
    const index = Math.floor(i * (data.length - 1) / 8);
    const value = data[index];
    sum = (sum + value) | 0;
    xor ^= Math.imul(value, weight(index));
  }
  return [sum >>> 0, xor >>> 0];
}

function scan(data) {
  let sum = 0;
  let xor = 0;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    sum = (sum + value) | 0;
    xor ^= Math.imul(value, weight(i));
  }
  return [sum >>> 0, xor >>> 0];
}

function scanNested(nested, words, sequence) {
  if (!Array.isArray(nested?.blocks) || nested.blocks[0]?.values[0] !== sequence) {
    throw new Error('Missing nested payload or sequence');
  }
  let sum = 0;
  let xor = 0;
  let cursor = 0;
  for (const { offset, values } of nested.blocks) {
    if (offset !== cursor || !Array.isArray(values) || values.length !== Math.min(words - cursor, blockWords)) {
      throw new Error('Invalid nested block layout');
    }
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      sum = (sum + value) | 0;
      xor ^= Math.imul(value, weight(offset + i));
    }
    cursor += values.length;
  }
  if (cursor !== words) throw new Error('Invalid nested word count');
  return [sum >>> 0, xor >>> 0];
}

export function verifyRead(payload, words, sequence, read) {
  if (!(payload instanceof Uint32Array)) {
    if (read !== 'scan') throw new Error('Probe requires a typed view');
    return scanNested(payload, words, sequence);
  }
  if (payload.length !== words || payload[0] !== sequence) throw new Error('Invalid length or sequence');
  return read === 'probe' ? probe(payload) : scan(payload);
}
