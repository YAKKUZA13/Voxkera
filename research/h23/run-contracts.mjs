import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { compareHeightfield, heightCases, heightfieldId, scalarHeightfield } from './heightfield.mjs';
import { terrainLifecycleCase, terrainLifecycleId } from './lifecycle.mjs';
import {
  buildingCase, buildingId, buildingInput, buildingInvalidCases, characterCase, characterId, characterInput, characterInvalidCases,
} from './recipes.mjs';
import { pickingCase, pickingId, spatialBudgetChecks, spatialCase, spatialId } from './spatial.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({ options: {
  extended: { type: 'boolean' }, seed: { type: 'string', default: '417' },
  only: { type: 'string' }, fixture: { type: 'string' }, output: { type: 'string' },
} });
const seed = Number(values.seed);
assert.match(values.seed, /^\d+$/);
assert.ok(seed >= 0 && seed <= 0xffffffff, 'Seed must fit uint32');
const summarize = source => createHash('sha256').update(source).digest('hex');
const hash = data => summarize(JSON.stringify(data));
const output = path.resolve(root, values.output ?? 'artifacts/h23/contracts');
mkdirSync(output, { recursive: true });
const out = mkdtempSync(path.join(output, values.extended ? 'extended-' : 'smoke-'));
const trace = path.join(out, 'cases.ndjson');
const readRecipe = (id, location) => [id, readFileSync(path.join(root, location), 'utf8')];
const extended = Boolean(values.extended);
const registry = new Map([
  [heightfieldId, input => compareHeightfield(input, scalarHeightfield(input))],
  [spatialId, ({ seed, steps, cellSize }) => {
    const queries = spatialCase(seed, steps, cellSize);
    return { queries: queries.length, queryResultSha256: hash(queries), insertRemoveClearChecks: steps + 6 };
  }],
  [pickingId, ({ seed }) => pickingCase(seed)],
  [characterId, ({ source }) => characterCase(source)],
  [buildingId, ({ recipe }) => buildingCase(recipe)],
  [terrainLifecycleId, ({ seed }) => terrainLifecycleCase(seed)],
]);

assert.ok(!values.only || registry.has(values.only), 'Unknown contract');
const counts = Object.fromEntries([...registry.keys()].filter(id => !values.only || id === values.only)
  .map(id => [id, { passed: 0, failed: 0 }]));

async function check(contract, fixture, input, run = () => registry.get(contract)(input)) {
  if (!counts[contract]) return;
  const row = { contract, fixture, inputSha256: hash(input) };
  try {
    row.result = await run();
    row.status = 'pass';
    counts[contract].passed++;
  } catch (error) {
    row.status = 'fail';
    row.kind = error.kind ?? error.code ?? error.name;
    row.message = error.message;
    row.actual = error.actual;
    row.expected = error.expected;
    row.detail = error.detail;
    const failurePath = path.join(out, `${contract.replace('/', '_')}-${counts[contract].failed}.json`);
    writeFileSync(failurePath, JSON.stringify({ contract, fixture, input }, null, 2) + '\n');
    counts[contract].failed++;
  }
  appendFileSync(trace, JSON.stringify(row) + '\n');
}

function seededCases(count) {
  return Array.from({ length: count }, (_, index) => (seed + Math.imul(index, 0x9e3779b1)) >>> 0);
}

if (values.fixture) {
  const { contract, fixture, input } = JSON.parse(readFileSync(values.fixture, 'utf8'));
  assert.ok(counts[contract], 'Unknown contract');
  const controls = new Map([
    [spatialId, spatialBudgetChecks], [characterId, characterInvalidCases], [buildingId, buildingInvalidCases],
  ]);
  if (fixture === 'invalid-and-atomic') await check(contract, fixture, input, controls.get(contract));
  else await check(contract, fixture, input);
} else {
  for (const [index, input] of heightCases(extended ? 1000 : 20, seed).entries()) {
    await check(heightfieldId, index, input);
  }
  await check(spatialId, 'invalid-and-atomic', {}, spatialBudgetChecks);
  for (const [index, seed] of seededCases(extended ? 64 : 4).entries()) {
    await check(spatialId, index, { seed, steps: extended ? 250 : 70, cellSize: [1, 2.5, 4, 8][index % 4] });
  }
  for (const [index, seed] of seededCases(extended ? 12 : 1).entries()) await check(pickingId, index, { seed });
  await check(characterId, 'invalid-and-atomic', {}, characterInvalidCases);
  const production = [
    readRecipe('black-gold-knight', 'examples/character/public/characters/black-gold-knight.json'),
    readRecipe('copper-owl', 'examples/character/public/characters/copper-owl.json'),
    readRecipe('warden', 'examples/character/public/characters/warden.json'),
  ];
  for (const [id, source] of production) await check(characterId, id, { source });
  for (const [index, seed] of seededCases(extended ? 512 : 12).entries()) {
    await check(characterId, index, { source: JSON.stringify(characterInput(seed)) });
  }
  await check(buildingId, 'invalid-and-atomic', {}, buildingInvalidCases);
  for (const [index, seed] of seededCases(extended ? 512 : 12).entries()) await check(buildingId, index, { recipe: buildingInput(seed) });
  await check(terrainLifecycleId, 'stale-edit-close', { seed });
}

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const summary = {
  study: 'H23', revision: git('rev-parse', 'HEAD'), dirty: Boolean(git('status', '--short')),
  scope: extended ? 'extended' : 'smoke', seed, counts, node: process.version,
};
const hasFailures = Object.values(counts).some(result => result.failed);
writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ output: out, ...summary }, null, 2));
if (hasFailures) process.exitCode = 1;
