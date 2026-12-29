// Local, read-only SPEC-21 inventory. Never infer visual defects from compiler work.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { CHARACTER_LIMITS, characterShapeBounds, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { readInput, runtimeVersion } from './cli.mjs';
import { geometryProbes } from './geometry-probes.mjs';
import { baselineRecipe } from '../../research/e5/compare.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const sum = (rows, keys) => Object.fromEntries(keys.map(key => [key, rows.reduce((n, row) => n + row[key], 0)]));
const costs = ['shapes', 'boxes', 'ellipsoids', 'shapeBytes', 'candidateCells', 'meshingCells', 'voxels'];
const volume = (min, max) => min.reduce((n, low, i) => n * Math.max(0, max[i] - low + 1), 1);

function partCosts({ id, shapes }, voxels) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  let boxes = 0, candidateCells = 0;
  for (const shape of shapes) {
    if (shape.kind === 'box') boxes++;
    const bounds = characterShapeBounds(shape);
    const cells = volume(bounds.min, bounds.max);
    if (!cells) continue;
    candidateCells += cells;
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], bounds.min[i]);
      max[i] = Math.max(max[i], bounds.max[i]);
    }
  }
  return { id, shapes: shapes.length, boxes, ellipsoids: shapes.length - boxes, shapeBytes: bytes(shapes),
    candidateCells, meshingCells: volume(min, max), voxels };
}

function measure(asset) {
  const occupancy = new Map();
  function visit(node) {
    occupancy.set(node.name, node.voxels.length);
    node.children.forEach(visit);
  }
  visit(asset.character.root);
  const parts = asset.recipe.parts.map(part => partCosts(part, occupancy.get(part.id)));
  const totals = { parts: parts.length, ...sum(parts, costs) };
  // Detect drift if compiler accounting changes independently of this report.
  for (const key of ['parts', 'candidateCells', 'meshingCells', 'voxels']) assert.equal(totals[key], asset.metrics[key], key);
  return { totals, parts };
}

const warmups = 3, samples = 15;
function medianMs(run) {
  const times = [];
  for (let i = -warmups; i < samples; i++) {
    const start = performance.now();
    const result = run();
    const elapsed = performance.now() - start;
    assert.ok(result.ok);
    if (i >= 0) times.push(elapsed);
  }
  return times.sort((a, b) => a - b)[Math.floor(samples / 2)];
}

function auditFile(directory, file, timings) {
  const input = readInput(path.join(directory, file));
  const row = { file, validated: false, compiled: false };
  if (input.report) return { ...row, stage: 'input', errors: input.report.errors };
  const { text } = input;
  row.sha256 = hash(text);
  row.sourceBytes = Buffer.byteLength(text);
  const loaded = loadCharacterRecipe(text);
  if (!loaded.ok) return { ...row, stage: 'validation', errors: loaded.errors };
  const { recipe } = loaded;
  row.validated = true;
  row.id = recipe.id;
  row.recipeBytes = bytes(recipe);
  const result = compileCharacterAsset(recipe);
  if (!result.ok) return { ...row, stage: 'compilation', errors: result.errors };
  return { ...row, compiled: true, budget: recipe.budget, ...measure(result.asset),
    ...(timings ? { medianMs: { loadAndValidate: medianMs(() => loadCharacterRecipe(text)),
      validateAndVoxelize: medianMs(() => compileCharacterAsset(recipe)) } } : {}) };
}

function controls() {
  return geometryProbes.probes.map(probe => {
    const { id, candidate } = probe;
    if (candidate === 'extruded-profile') return { id, candidate, v1Baseline: null };
    const compiled = compileCharacterAsset(baselineRecipe(probe, 64));
    assert.ok(compiled.ok, id);
    return { id, candidate, v1Baseline: measure(compiled.asset).totals };
  });
}

export function auditGeometry(directory, { timings = false } = {}) {
  const files = [], skippedLinks = [];
  function walk(relative) {
    for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink()) skippedLinks.push(name);
      else if (entry.isDirectory()) walk(name);
      else if (entry.isFile() && /\.json$/i.test(name)) files.push(name);
    }
  }
  walk('');
  if (!files.length) throw new Error('No JSON files in the input directory');
  const assets = files.sort().map(file => auditFile(directory, file, timings));
  const compiled = assets.filter(row => row.compiled);
  const parts = compiled.flatMap(row => row.parts.map(part => ({ file: row.file, ...part })));
  const top = key => parts.toSorted((a, b) => b[key] - a[key]).slice(0, 10).map(({ file, id, [key]: value }) => ({ file, id, value }));
  return {
    reportVersion: 1, ok: compiled.length === assets.length, visualQuality: 'not-evaluated',
    engineRecipe: runtimeVersion('@voxkera/engine-recipe'), voxelCore: runtimeVersion(),
    corpusSha256: assets.every(row => row.sha256) ? hash(JSON.stringify(assets.map(row => [row.file, row.sha256]))) : null,
    files: assets.length, validated: assets.filter(row => row.validated).length, compiled: compiled.length,
    skippedLinks: skippedLinks.sort(), shapesPerPartLimit: CHARACTER_LIMITS.shapesPerPart,
    compiledTotals: { ...sum(compiled, ['sourceBytes', 'recipeBytes']), ...sum(compiled.map(row => row.totals), ['parts', ...costs]),
      partsAtShapeLimit: parts.filter(part => part.shapes === CHARACTER_LIMITS.shapesPerPart).length },
    topParts: Object.fromEntries(['shapes', 'shapeBytes', 'candidateCells', 'meshingCells', 'voxels'].map(key => [key, top(key)])),
    syntheticControls: controls(),
    ...(timings ? { timing: { warmups, samples, node: process.version, platform: process.platform, arch: process.arch } } : {}),
    assets,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const usage = 'node scripts/ai-native/geometry-audit.mjs <character-directory> [--timings]';
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      timings: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) console.log(usage);
    else {
      if (positionals.length !== 1) throw new Error(usage);
      const report = auditGeometry(positionals[0], values);
      console.log(JSON.stringify(report, null, 2));
      if (!report.ok) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
