// E0 inventory and warden baseline. Build the workspace before running this file.
// This is repository audit tooling, not the proposed public validate/render CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { CHARACTER_LIMITS, characterRecipeJsonSchema, loadCharacterRecipe, loadRecipe, compile } from '@voxkera/engine-recipe';
import { compileCharacterAsset, VoxelStampRegistry } from '@voxkera/voxel-core';
import { root, names, walk, readJson } from '../lib.mjs';
import gate from '../png-visual-gate.cjs';

const relative = file => path.relative(root, file).split(path.sep).join('/');
const sha256 = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
const output = path.join(root, 'artifacts/ai-native', process.argv[2] ?? `baseline-${new Date().toISOString().slice(0, 10)}`);
assert.equal(path.dirname(output), path.join(root, 'artifacts/ai-native'), 'Use one output directory name');
fs.mkdirSync(output, { recursive: true });
const write = (name, value) => fs.writeFileSync(path.join(output, name), JSON.stringify(value, null, 2) + '\n');
// Invalidate an older success manifest before any operation that can fail.
fs.rmSync(path.join(output, 'summary.json'), { force: true });

const sourceFiles = names.flatMap(name => [path.join(root, 'packages', name, 'package.json'), ...walk(path.join(root, 'packages', name, 'src'))]);
sourceFiles.push(...walk(path.join(root, 'examples/character/src')), path.join(root, 'package.json'), path.join(root, 'package-lock.json'));
const packages = names.map(name => {
  const manifest = readJson(path.join(root, 'packages', name, 'package.json'));
  const api = readJson(path.join(root, 'docs/public-api.json'))[manifest.name];
  return { name: manifest.name, version: manifest.version, rootExports: manifest.exports,
    dependencies: manifest.dependencies ?? {}, peerDependencies: manifest.peerDependencies ?? {},
    declarationExports: api.exports, declarations: api.declarations };
});
const schema = characterRecipeJsonSchema();
write('character.schema.json', schema);

const fixtureDirs = ['tests/fixtures', 'examples/character/public/characters',
  'packages/engine-recipe/skills/tower-assets/assets', 'docs/voxkera_ai_native_spec/examples'];
const fixtures = fixtureDirs.flatMap(dir => walk(path.join(root, dir))).filter(file => file.endsWith('.json')).map(file => {
  const source = fs.readFileSync(file);
  const loaded = loadCharacterRecipe(source.toString('utf8'));
  const compiled = loaded.ok ? compileCharacterAsset(loaded.recipe) : loaded;
  return { file: relative(file), sha256: sha256(source), bytes: source.length,
    structuralAndSemantic: loaded.ok ? 'passed' : 'failed', compilation: compiled.ok ? 'passed' : 'failed',
    ...(compiled.ok ? { id: compiled.asset.recipe.id, metrics: compiled.asset.metrics } : { errors: compiled.errors }) };
});
write('fixtures.json', fixtures);
assert.ok(fixtures.every(fixture => fixture.compilation === 'passed'), 'Every existing character sample must compile');
for (const name of ['warden', 'lantern-beetle', 'rune-sword']) {
  const copies = fixtures.filter(fixture => fixture.file.endsWith(`/${name}.json`));
  assert.equal(new Set(copies.map(fixture => fixture.sha256)).size, 1, `${name}: served fixture differs from regression input`);
  assert.equal(sha256(fs.readFileSync(path.join(root, `examples/character/dist/characters/${name}.json`))), copies[0].sha256, 'Rebuild stale preview assets');
}
// Building v3 has no JSON fixture in this checkout. Use its actual registry and
// save the exact synthetic input separately from the existing character corpus.
const building = { format_version: 3, name: 'ai-native-audit-box', palette: 'audit', seed: 7,
  units: [{ type: 'Part', id: 'box', asset: 'box', at: { type: 'At', pos: [0, 0, 0] } }] };
write('building-v3-input.json', building);
const buildingResult = compile(loadRecipe(JSON.stringify(building)), new VoxelStampRegistry());
assert.ok(buildingResult.ok, JSON.stringify(buildingResult));
assert.equal(buildingResult.recipe.format_version, 2);
assert.equal(buildingResult.recipe.parts.length, 1);
write('building-v3-result.json', buildingResult);
const inventory = { baselineCommit: git('rev-parse', 'HEAD'), observedWorkingTree: git('status', '--short'),
  environment: { node: process.version, os: os.type(), release: os.release(), arch: os.arch() },
  packages, limits: CHARACTER_LIMITS, schemaSha256: sha256(JSON.stringify(schema)),
  sourceHashes: Object.fromEntries(sourceFiles.map(file => [relative(file), sha256(fs.readFileSync(file))])), fixtures };
write('inventory.json', inventory);

let browser, page, server;
const errors = [], screenshots = {};
try {
  server = await preview({ root: path.join(root, 'examples/character'), configFile: false, logLevel: 'silent',
    preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
  const installedChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath = process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(installedChrome) ? installedChrome : undefined);
  const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  browser = await chromium.launch({ headless: true, executablePath, args });
  page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' || /GPUValidationError|Invalid ShaderModule|Invalid RenderPipeline/i.test(message.text())) errors.push(message.text());
  });
  page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  const route = `http://127.0.0.1:${server.httpServer.address().port}/`;
  await page.goto(route, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.body.dataset.characterReady === 'warden' && window.__voxkeraDiagnostics?.().ready
    && window.__voxkeraDiagnostics().frames > 10, null, { timeout: 60_000 });
  assert.equal(sha256(await (await page.request.get(new URL('/characters/warden.json', route).href)).body()),
    fixtures.find(fixture => fixture.file === 'tests/fixtures/warden.json').sha256);
  await page.locator('#character-play').uncheck();
  await page.locator('#character-clip').selectOption('');
  const renderer = await page.locator('canvas').evaluate(canvas => {
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) throw new Error('Expected the existing WebGL viewer');
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    return { version: gl.getParameter(gl.VERSION), vendor: gl.getParameter(gl.VENDOR),
      renderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
  });
  for (const view of ['front', 'side', 'back', 'three-quarter']) {
    await page.locator('#character-view').selectOption(view);
    const frame = await page.evaluate(() => window.__voxkeraDiagnostics().frames);
    await page.waitForFunction(frame => window.__voxkeraDiagnostics().frames > frame + 2, frame);
    const canvas = page.locator('canvas'), bounds = await canvas.boundingBox(), png = await canvas.screenshot();
    const nonblank = gate.visualGate(png, bounds);
    const dimensions = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
    assert.equal(dimensions.width, Math.round(bounds.width)); assert.equal(dimensions.height, Math.round(bounds.height));
    const file = `warden-${view}.png`;
    fs.writeFileSync(path.join(output, file), png);
    screenshots[view] = { file, sha256: sha256(png), bytes: png.length, ...dimensions, nonblank };
  }
  assert.equal(new Set(Object.values(screenshots).map(capture => capture.sha256)).size, 4, 'Named views must differ');
  const diagnostics = await page.evaluate(() => window.__voxkeraDiagnostics());
  await page.evaluate(() => window.__voxkeraDispose());
  assert.deepEqual(errors, []);
  write('summary.json', { ok: true, testedWorkspace: root, baselineCommit: inventory.baselineCommit,
    fixture: fixtures.find(fixture => fixture.file === 'tests/fixtures/warden.json'),
    browser: { version: browser.version(), executablePath: executablePath ?? chromium.executablePath(), args,
      viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1, route, renderer, diagnostics },
    pose: 'rest', screenshots, consoleErrors: errors, fidelityReview: 'notEvaluated',
    humanReview: 'notEvaluated', runtimePerformance: 'notMeasured' });
  fs.rmSync(path.join(output, 'capture-error.json'), { force: true });
  console.log(`PASS E0: ${fixtures.length} character files validated/compiled; Building v3 -> v2; four nonblank warden views -> ${relative(output)}`);
} catch (error) {
  write('capture-error.json', { error: String(error), errors });
  throw error;
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
}
