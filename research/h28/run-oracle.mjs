import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from '../../research/e6/content-cache.mjs';
import { buildArtifact, compileArtifact, CompilerCache } from './artifact.mjs';
import { actualCompiler, irCompiler, options } from './ir.mjs';
import { inputs, sampleRecipe } from './fixtures.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({ options: { 'wave-a': { type: 'string' }, extended: { type: 'boolean' } } });
const waveA = path.resolve(values['wave-a'] ?? root);
const { characterCase } = await import(pathToFileURL(path.join(waveA, 'research/h23/recipes.mjs')).href);
const recipes = await inputs(root, waveA);
const fixtures = [...recipes.local, ['repeated-deep-24', recipes.deep], ['signed-zero', recipes.negatives],
  ...recipes.variants.slice(0, values.extended ? 16 : 1).map((text, index) => [`w27-knight-${index}`, text]),
  ...(values.extended ? recipes.variantsSmall.map((text, index) => [`topology-variant-${index}`, text]) : [])];
const results = [];
const destination = path.join(root, 'artifacts/research/h28/oracle');
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, values.extended ? 'extended-' : 'smoke-'));
const write = () => writeFileSync(path.join(out, 'correctness.json'), JSON.stringify(results, null, 2) + '\n');

async function check(id, scenario) {
  try {
    results.push({ id, passed: true, ...(await scenario()) });
  } catch (error) {
    results.push({ id, passed: false, error: error.stack });
    write();
    throw error;
  }
}

for (const [id, text] of fixtures) await check(id, async () => {
  const approved = characterCase(text);
  const baseline = actualCompiler(text);
  assert.ok(baseline.result.ok);
  const candidates = Object.keys(options).map(variant => {
    const candidate = irCompiler(text, variant);
    assert.deepEqual(candidate.result, baseline.result);
    assert.equal(candidate.passes, 2);
    return { variant, bytes: candidate.irBytes, programs: candidate.programs };
  });
  return { approved, candidates };
});

await check('loader-and-executor-diagnostics', () => {
  const malformed = ['{', ...[
    recipe => { recipe.formatVersion = 2; },
    recipe => { recipe.parts[0].shapes[0].color = 'missing'; },
    recipe => { recipe.budget.maxCandidateCells = 1; },
    recipe => { recipe.budget.maxVoxels = 1; },
    recipe => { recipe.parts[0].shapes = [
      { kind: 'ellipsoid', center: [.5, .5, .5], radii: [.2, .2, .2], color: 'base' },
    ]; },
  ].map(mutate => {
    const recipe = sampleRecipe();
    mutate(recipe);
    return JSON.stringify(recipe);
  })];
  const outcomes = [];
  for (const text of malformed) {
    const { result } = actualCompiler(text);
    assert.equal(result.ok, false);
    for (const variant of Object.keys(options)) assert.deepEqual(irCompiler(text, variant).result, result);
    outcomes.push(result.errors[0].code);
  }
  return { outcomes };
});

await check('artifact', async () => {
  const text = recipes.negatives;
  const variant = 'combined';
  const built = await buildArtifact(text, variant);
  const baseline = actualCompiler(text).result;
  const loaded = await compileArtifact(text, variant, built);
  assert.equal(loaded.path, 'artifact');
  assert.deepEqual(loaded.result, baseline);
  const truncated = built.bytes.slice(0, built.bytes.length - 8);
  const version = built.bytes.slice();
  new DataView(version.buffer).setUint32(4, 99, true);
  const wrongOpcode = built.bytes.slice();
  const header = new DataView(wrongOpcode.buffer);
  const align = offset => Math.ceil(offset / 8) * 8;
  const first = align(48 + header.getUint32(12, true));
  const next = align(first + header.getUint32(16, true));
  const opcode = align(next + header.getUint32(20, true));
  wrongOpcode[opcode] = 3;
  const trusted = async bytes => ({ bytes, manifest: { ...built.manifest, artifactSha256: await sha256(bytes) } });
  const alternatives = [
    ['ArtifactDigest', { ...built, bytes: truncated }, text],
    ['PayloadBounds', await trusted(truncated), text],
    ['FormatVersion', await trusted(version), text],
    ['OpcodeOrMaterial', await trusted(wrongOpcode), text],
    ['ManifestIdentity', { ...built, manifest: { ...built.manifest, compilerVersion: 'stale' } }, text],
    ['ManifestIdentity', built, recipes.local[0][1]],
  ];
  const checked = [];
  for (const [reason, artifact, source] of alternatives) {
    const loaded = await compileArtifact(source, variant, artifact);
    assert.equal(loaded.path, 'fallback');
    assert.equal(loaded.reason, reason);
    assert.deepEqual(loaded.result, actualCompiler(source).result);
    checked.push(reason);
  }
  return { bytes: built.bytes.length, expectedSource: built.manifest.rawHash, checked };
});

await check('cache-and-lifetime', async () => {
  const cache = new CompilerCache({ maxEntries: 1 });
  const [a, b] = recipes.variantsSmall;
  const first = await cache.compile(a, 'combined');
  assert.equal(first.path, 'cache-miss');
  first.result.asset.recipe.palette[0].color[0] = 0;
  const again = await cache.compile(a, 'combined');
  assert.equal(again.passes, 0);
  assert.equal(again.path, 'cache-hit');
  assert.deepEqual(again.result, actualCompiler(a).result);
  await cache.compile(b, 'combined');
  assert.equal(cache.stats().evicted, 1);
  const stats = cache.stats();
  cache.close();
  assert.equal(cache.stats().logicalBytes, 0);
  await assert.rejects(() => cache.compile(a, 'combined'), { code: 'CacheClosed' });

  const reuse = new CompilerCache({ topology: true });
  const miss = await reuse.compile(a, 'combined');
  const hit = await reuse.compile(b, 'combined');
  assert.equal(miss.path, 'cache-miss');
  assert.equal(hit.path, 'cache-hit');
  assert.equal(hit.passes, 2);
  assert.deepEqual(hit.result, actualCompiler(b).result);
  const topology = reuse.stats();
  reuse.close();

  const limited = new CompilerCache({ maxEntries: 1, maxBytes: 1 });
  await limited.compile(a, 'combined');
  assert.equal(limited.stats().entries, 0);
  assert.equal(limited.stats().logicalBytes, 0);
  limited.close();
  const controller = new AbortController();
  const task = buildArtifact(a, 'combined', controller.signal);
  controller.abort();
  await assert.rejects(task, { name: 'AbortError' });
  assert.throws(() => irCompiler(a, 'combined', controller.signal), { name: 'AbortError' });
  return { stats, topology, boundedOversized: true, cancellation: true };
});

write();
console.log(JSON.stringify({ output: out, passed: results.length }));
