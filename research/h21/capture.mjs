import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compileCharacterAsset } from '../../packages/voxel-core/src/character-asset.ts';
import { computeGreedyGeometry } from '../../packages/voxel-core/src/voxel-greedy.ts';
import { fixtures, geometryDigest } from '../../scripts/greedy-fixtures.mjs';

const domains = {
  'recipe-part': 'character-asset.ts',
  'sparse-greedy': 'greedy-field.ts',
};

function parsePosition(key) {
  const values = key.split(',').map(Number);
  assert.equal(values.length, 3);
  assert.ok(values.every(Number.isSafeInteger));
  assert.equal(values.join(','), key, 'Observed key must round-trip with the current numeric identity');
  return values;
}

// Trace a synchronous production invocation once, outside measurement. Record the
// native Map outcomes as the replay oracle, encoding object references as tokens.
function capture(domain, run) {
  const NativeMap = globalThis.Map, maps = [];
  const file = domains[domain];
  const lines = readFileSync(new URL('../../packages/voxel-core/src/' + file, import.meta.url), 'utf8').split('\n');
  const line = lines.findIndex(value => value.includes('const cells = new Map<string,')) + 1;
  assert.ok(line, 'Selected production Map declaration not found');
  class TracedMap extends NativeMap {
    constructor(...args) {
      super(...args);
      const caller = new Error().stack.split('\n')[2];
      if (!caller.includes(file + ':' + line + ':')) return;
      assert.equal(args.length, 0);
      this.operations = [];
      this.tokens = new WeakMap();
      this.tokenCount = 0;
      maps.push(this.operations);
    }
    record(kind, key, result) {
      if (this.operations) this.operations.push([kind, parsePosition(key), key, result]);
    }
    get(key) {
      const result = super.get(key);
      this.record('get', key, result === undefined ? undefined : this.tokens?.get(result));
      return result;
    }
    has(key) {
      const result = super.has(key);
      this.record('has', key, result);
      return result;
    }
    set(key, value) {
      super.set(key, value);
      if (this.operations) {
        this.tokens.set(value, ++this.tokenCount);
        this.record('set', key, this.tokenCount);
      }
      return this;
    }
    values() {
      const observed = super.values();
      if (!this.operations) return observed;
      const values = [...observed];
      this.operations.push(['values', null, null, values.map(value => this.tokens.get(value))]);
      return values.values();
    }
  }

  globalThis.Map = TracedMap;
  try {
    const source = run();
    assert.ok(maps.length, 'Trace did not reach the selected production Map');
    return { maps, source };
  } finally {
    globalThis.Map = NativeMap;
  }
}

export function productionTraces() {
  const assets = [
    '../../examples/character/public/characters/black-gold-knight.json',
    '../../examples/asset-game/public/assets/studio-owl.json',
  ];
  const traces = assets.map(path => {
    const bytes = readFileSync(new URL(path, import.meta.url));
    const input = JSON.parse(bytes);
    const { maps, source } = capture('recipe-part', () => {
      const result = compileCharacterAsset(input);
      assert.ok(result.ok, JSON.stringify(result.errors));
      return {
        asset: result.asset.recipe.id,
        inputSha256: createHash('sha256').update(bytes).digest('hex'),
        metrics: result.asset.metrics,
      };
    });
    return { name: source.asset, domain: 'recipe-part', input: source, maps };
  });

  // Exercise the current sparse path, using the existing seeded terrain input.
  // Translating the second island preserves its geometry and selects hybridField's
  // sparse storage on the public mesher entry point.
  const island = fixtures()['sparse-32'];
  for (const copies of [2, 4]) {
    const voxels = Array.from({ length: copies }, (_, i) =>
      island.map(voxel => ({ ...voxel, x: voxel.x + 512 * i }))).flat();
    const { maps, source } = capture('sparse-greedy', () => ({
      voxels: voxels.length, digest: geometryDigest(computeGreedyGeometry(voxels, false)),
    }));
    traces.push({
      name: 'sparse-terrain-islands-' + copies, domain: 'sparse-greedy',
      input: { ...source, sourceFixture: 'scripts/greedy-fixtures.mjs:sparse-32', seed: 417, copies, stepX: 512 },
      maps,
    });
  }
  return traces;
}

export function syntheticTrace(name, count, cardinality, seed, hitPercent, skewed) {
  let state = seed;
  const random = maximum => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % maximum;
  };
  const expected = new Map(), operations = [];
  const position = index => [index % 127 - 63, Math.floor(index / 127), -7];
  function append(kind, index, value) {
    const key = position(index), stringKey = key.join(',');
    operations.push([kind, key, stringKey, value]);
  }
  for (let i = 0; i < cardinality; i++) {
    append('set', i, i + 1);
    expected.set(i, i + 1);
  }
  for (let i = cardinality; i < count; i++) {
    const popular = skewed && random(10) < 8 ? Math.ceil(cardinality / 10) : cardinality;
    const index = random(100) < hitPercent ? random(popular) : cardinality + random(cardinality);
    append('get', index, expected.get(index));
  }
  return {
    name, domain: 'synthetic', input: { count, cardinality, seed, hitPercent, skewed },
    maps: [operations],
  };
}

