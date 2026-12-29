import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compileDesign } from '../scripts/ai-native/design/compile.mjs';
import { compileDesignV2, prepareDesignV2 } from '../scripts/ai-native/design/v2/index.mjs';
import { compileGeometry } from '../scripts/ai-native/design/v2/geometry/index.mjs';

const read = (name) =>
  JSON.parse(readFileSync('skills/voxkera-assets/assets/design/geometry/' + name + '.json'));
const base = read('kite');
const plain = { kind: 'character-design', formatVersion: 2, base, geometry: [] };
assert.deepEqual(compileDesignV2(plain).recipe, compileDesign(base).recipe);
const decorated = { ...plain, geometry: read('profiles') };
assert.deepEqual(
  compileDesignV2(decorated).recipe,
  compileGeometry(base, decorated.geometry).recipe,
);
const medium = { ...decorated, detail: { profile: 'rich', surface: 1 } };
const expected = compileDesignV2(medium);
const cap = expected.report.metrics.voxels;
const source = { ...decorated, detail: { profile: 'rich', budget: { voxels: cap } } };
const saved = structuredClone(source);
const result = compileDesignV2(source);
assert.equal(result.report.detail.attempts.length, 2);
assert.equal(result.report.detail.attempts[0].reduce, 'surface');
assert.deepEqual(result.recipe, expected.recipe);
assert.deepEqual(source, saved);
const { compile } = prepareDesignV2(source);
const alternate = structuredClone(base);
alternate.palette.light = '#ee3300';
assert.deepEqual(compile(alternate).recipe, compileDesignV2({ ...medium, base: alternate }).recipe);
assert.notDeepEqual(result.recipe, compile(alternate).recipe);
for (const change of [
  { formatVersion: 1 },
  { kind: 'character' },
  { code: true },
  { detail: { profile: 'ultra' } },
  { geometry: [{ kind: 'script' }] },
  { base: { ...base, coreY: 0 } },
])
  assert.throws(() => compileDesignV2({ ...source, ...change }));
console.log(
  'PASS combined design, V1 compatibility, seven profiles, budget rollback and visual recompile',
);
