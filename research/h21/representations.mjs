import assert from 'node:assert/strict';

export const versions = ['string', 'precomputed', 'number', 'bigint', 'nested', 'hash'];
const bigintOffset = 2n ** 53n;
const keyOf = ([x, y, z]) => x + ',' + y + ',' + z;
const same = ([x, y, z], other) => x === other[0] && y === other[1] && z === other[2];

export function envelope(operations) {
  const lower = [Infinity, Infinity, Infinity], upper = [-Infinity, -Infinity, -Infinity];
  for (const [, position] of operations) {
    if (!position) continue;
    for (let axis = 0; axis < 3; axis++) {
      lower[axis] = Math.min(lower[axis], position[axis]);
      upper[axis] = Math.max(upper[axis], position[axis]);
    }
  }
  if (lower[0] === Infinity) return { lower: [0, 0, 0], sizes: [1, 1, 1] };
  const sizes = upper.map((value, i) => value - lower[i] + 1);
  return { lower, sizes };
}

function numberKey({ lower, sizes }) {
  const [minX, minY, minZ] = lower, [width, height, depth] = sizes;
  assert.ok(Number.isSafeInteger(width * height * depth), 'Number packing envelope exceeds safe capacity');
  return ([x, y, z]) => {
    const dx = x - minX, dy = y - minY, dz = z - minZ;
    if (dx < 0 || dx >= width || dy < 0 || dy >= height || dz < 0 || dz >= depth) {
      throw new RangeError('Key outside the proven Number packing envelope');
    }
    return dx + width * (dy + height * dz);
  };
}

function bigintKey([x, y, z]) {
  return ((BigInt(x) + bigintOffset) << 108n) + ((BigInt(y) + bigintOffset) << 54n) + BigInt(z) + bigintOffset;
}

function flat(key) {
  const entries = new Map();
  return {
    get: (position, text) => entries.get(key(position, text)),
    has: (position, text) => entries.has(key(position, text)),
    set: (position, text, value) => entries.set(key(position, text), value),
    delete: (position, text) => entries.delete(key(position, text)),
    values: () => entries.values(),
  };
}

function nested(ordered) {
  const xs = new Map(), order = ordered ? new Map() : null;
  return {
    get: ([x, y, z]) => xs.get(x)?.get(y)?.get(z)?.value,
    has: ([x, y, z]) => xs.get(x)?.get(y)?.has(z) ?? false,
    set([x, y, z], _text, value) {
      let ys = xs.get(x);
      if (!ys) xs.set(x, (ys = new Map()));
      let zs = ys.get(y);
      if (!zs) ys.set(y, (zs = new Map()));
      let entry = zs.get(z);
      if (!entry) zs.set(z, (entry = { value }));
      else entry.value = value;
      order?.set(entry, value);
    },
    delete([x, y, z]) {
      const ys = xs.get(x), zs = ys?.get(y), entry = zs?.get(z);
      if (!entry) return false;
      zs.delete(z);
      order?.delete(entry);
      if (!zs.size) ys.delete(y);
      if (!ys.size) xs.delete(x);
      return true;
    },
    values: () => order.values(),
  };
}

function hashBuckets(ordered, mask) {
  const buckets = new Map(), order = ordered ? new Map() : null;
  const hash = ([x, y, z]) =>
    Math.imul(x, 73856093) + Math.imul(y, 19349663) + Math.imul(z, 83492791) & mask;
  const find = (position, bucket = buckets.get(hash(position))) =>
    bucket?.find(entry => same(position, entry.position));
  return {
    get: position => find(position)?.value,
    has: position => find(position) !== undefined,
    set(position, _text, value) {
      const id = hash(position);
      let bucket = buckets.get(id);
      if (!bucket) buckets.set(id, (bucket = []));
      let entry = find(position, bucket);
      if (!entry) {
        entry = { position: [...position], value };
        bucket.push(entry);
      } else entry.value = value;
      order?.set(entry, value);
    },
    delete(position) {
      const id = hash(position), bucket = buckets.get(id);
      if (!bucket) return false;
      const index = bucket.findIndex(entry => same(position, entry.position));
      if (index < 0) return false;
      order?.delete(bucket[index]);
      bucket.splice(index, 1);
      if (!bucket.length) buckets.delete(id);
      return true;
    },
    values: () => order.values(),
  };
}

export function createCache(version, bounds, ordered, hashMask = -1) {
  switch (version) {
    case 'string': return flat(keyOf);
    case 'precomputed': return flat((_position, text) => text);
    case 'number': return flat(numberKey(bounds));
    case 'bigint': return flat(bigintKey);
    case 'nested': return nested(ordered);
    case 'hash': return hashBuckets(ordered, hashMask);
    default: throw new Error('Unsupported variant ' + version);
  }
}

export function replay(map, cache, check) {
  let checksum = 0;
  for (const [kind, position, text, expected] of map) {
    if (kind === 'set') {
      cache.set(position, text, expected);
    } else if (kind === 'values') {
      const values = cache.values();
      if (check) assert.deepEqual([...values], expected);
      else for (const value of values) checksum = (checksum + value) | 0;
    } else {
      const result = cache[kind](position, text);
      if (check) assert.equal(result, expected, kind + ' ' + text);
      checksum = (checksum + (result || 0)) | 0;
    }
  }
  return checksum;
}

export function boundaryChecks() {
  const coordinates = [
    [-0, 0, 0],
    [0, 0, 0],
    [-1, -2, -3],
    [2 ** 32, 0, 0],
    [0, 0, 0],
    [2 ** 40 - 1, 0, 0],
  ];
  const expected = new Map(), operations = [];
  for (const [i, position] of coordinates.entries()) {
    const text = keyOf(position);
    operations.push(['get', position, text, expected.get(text)], ['set', position, text, i + 1]);
    expected.set(text, i + 1);
  }
  operations.push(['values', null, null, [...expected.values()]]);
  for (const position of coordinates) {
    const text = keyOf(position);
    operations.push(['delete', position, text, expected.delete(text)], ['get', position, text, undefined]);
  }
  operations.push(['values', null, null, []]);
  const bounds = envelope(operations);
  for (const version of versions) replay(operations, createCache(version, bounds, true, 0), true);
  const extreme = createCache('bigint', bounds, false);
  extreme.set([2 ** 52 - 1, 0, -(2 ** 52)], '', 1);
  assert.equal(extreme.get([2 ** 52 - 1, 0, -(2 ** 52)]), 1);
  assert.equal(extreme.get([2 ** 52 - 1, 0, -(2 ** 52) + 1]), undefined);
  assert.throws(() => createCache('number', { lower: [0, 0, 0], sizes: [2 ** 26, 2 ** 26, 2] }, true), /safe capacity/);
  const local = createCache('number', { lower: [0, 0, 0], sizes: [2, 2, 2] }, true);
  assert.throws(() => local.get([2, 0, 0]), /outside/);
}

