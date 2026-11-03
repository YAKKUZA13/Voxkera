// E1 fixture review through the existing Example; not a general render CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { root, readJson } from '../lib.mjs';
import gate from '../png-visual-gate.cjs';

const { values } = parseArgs({ options: { case: { type: 'string' } } });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const relative = file => path.relative(root, file).split(path.sep).join('/');
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const allCases = readJson(path.join(root, 'tests/ai-native/cases.json'));
const cases = values.case ? allCases.filter(item => item.id === values.case) : allCases;
assert.ok(cases.length, 'Unknown sample case');
const output = path.join(root, 'artifacts/ai-native/e1');
fs.mkdirSync(output, { recursive: true });
const indexFile = path.join(output, values.case ? `captures-${values.case}.json` : 'captures.json');
fs.rmSync(indexFile, { force: true });
// Load/compile before launching Chromium or allocating render resources.
const inputs = cases.map(item => {
  const bytes = fs.readFileSync(path.join(root, item.recipe)), source = bytes.toString('utf8');
  const loaded = loadCharacterRecipe(source); assert.ok(loaded.ok, JSON.stringify(loaded));
  const compiled = compileCharacterAsset(loaded.recipe); assert.ok(compiled.ok, JSON.stringify(compiled));
  return { ...item, source, hash: sha256(bytes), compiled };
});
const server = await preview({ root: path.join(root, 'examples/character'), configFile: false,
  logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
let browser, page;
const errors = [], summaries = [];
try {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath = process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined);
  browser = await chromium.launch({ headless: true, executablePath,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' || /GPUValidationError|Invalid ShaderModule|Invalid RenderPipeline/i.test(message.text())) errors.push(message.text()); });
  page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  await page.goto(url, { waitUntil: 'networkidle' });
  const ready = async id => page.waitForFunction(id => document.body.dataset.characterReady === id
    && window.__voxkeraDiagnostics?.().ready && window.__voxkeraDiagnostics().frames > 10, id, { timeout: 60000 });
  const painted = async () => {
    const frame = await page.evaluate(() => window.__voxkeraDiagnostics().frames);
    await page.waitForFunction(frame => window.__voxkeraDiagnostics().frames > frame + 2, frame);
  };
  await ready('warden');
  const renderer = await page.locator('canvas').evaluate(canvas => {
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return { version: gl.getParameter(gl.VERSION), renderer: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) };
  });
  for (const item of inputs) {
    const dir = path.join(output, 'renders', item.id, item.hash);
    fs.mkdirSync(dir, { recursive: true });
    fs.rmSync(path.join(dir, 'summary.json'), { force: true });
    // Rasterize original test art for reproducibility, never render the recipe as its own reference.
    let reference = null;
    if (item.reference) {
      const bytes = fs.readFileSync(path.join(root, item.reference));
      const referencePage = await browser.newPage({ viewport: { width: 640, height: 640 }, deviceScaleFactor: 1 });
      try {
        await referencePage.setContent('<style>body{margin:0}svg{display:block}</style>' + bytes.toString('utf8'));
        const png = await referencePage.locator('svg').screenshot();
        fs.writeFileSync(path.join(dir, 'reference.png'), png);
        reference = { source: item.reference, sourceSha256: sha256(bytes), file: 'reference.png', sha256: sha256(png) };
      } finally { await referencePage.close(); }
    }
    await page.locator('#character-import').setInputFiles(path.join(root, item.recipe));
    await ready(item.compiled.asset.recipe.id);
    assert.equal(await page.locator('#character-errors').textContent(), '');
    await page.locator('#character-play').uncheck();
    await page.locator('#character-clip').selectOption('');
    await page.locator('#character-resolution').selectOption('0');
    const captures = {};
    const capture = async name => {
      await painted();
      const canvas = page.locator('canvas'), bounds = await canvas.boundingBox(), png = await canvas.screenshot();
      const nonblank = gate.visualGate(png, bounds);
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      assert.equal(width, Math.round(bounds.width)); assert.equal(height, Math.round(bounds.height));
      const file = `${name}.png`; fs.writeFileSync(path.join(dir, file), png);
      captures[name] = { file, sha256: sha256(png), width, height, bytes: png.length, nonblank };
    };
    for (const view of ['front', 'side', 'back', 'three-quarter']) {
      await page.locator('#character-view').selectOption(view); await capture(view);
    }
    // Verify the actual UI export, not a hand-built serialization in the harness.
    const event = page.waitForEvent('download'); await page.locator('#character-export').click();
    const download = await event; await download.saveAs(path.join(dir, 'export.json'));
    assert.deepEqual(readJson(path.join(dir, 'export.json')), item.compiled.asset.recipe, 'Example import/export lost source data');
    const clip = item.compiled.asset.recipe.clips[0];
    if (clip) {
      await page.locator('#character-clip').selectOption(clip.id);
      for (const [label, time] of [['start', 0], ['middle', clip.duration / 2], ['end', clip.duration]]) {
        await page.locator('#character-time').evaluate((input, time) => {
          input.value = String(time); input.dispatchEvent(new Event('input', { bubbles: true }));
        }, time);
        await capture(`motion-${label}`);
      }
    }
    const result = { ok: true, id: item.id, testedWorkspace: root, recipe: item.recipe,
      recipeSha256: item.hash, reference, validation: 'passed', compilation: 'passed',
      metrics: item.compiled.asset.metrics, importedAndExportedWithoutLoss: true,
      browser: { version: browser.version(), executablePath: executablePath ?? chromium.executablePath(),
        viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, pixelHeight: 0, renderer, url },
      camera: { front: [Math.PI / 2, Math.PI / 2], side: [0, Math.PI / 2], back: [-Math.PI / 2, Math.PI / 2], 'three-quarter': [Math.PI / 4, 1.1] },
      captures, motion: clip ? { clip: clip.id, times: [0, clip.duration / 2, clip.duration] } : null,
      visualReview: 'notEvaluated', humanApproval: 'notEvaluated', runtimePerformance: 'notMeasured' };
    assert.deepEqual(errors, [], 'Browser errors');
    write(path.join(dir, 'summary.json'), result);
    summaries.push({ id: item.id, recipeSha256: item.hash, summary: relative(path.join(dir, 'summary.json')) });
    console.log(`PASS ${item.id}: ${result.metrics.parts} parts, ${result.metrics.voxels} voxels, ${Object.keys(captures).length} nonblank PNG, UI round-trip`);
  }
  await page.evaluate(() => window.__voxkeraDispose());
  assert.deepEqual(errors, []);
  write(indexFile, summaries);
  fs.rmSync(path.join(output, 'capture-error.json'), { force: true });
} catch (error) {
  write(path.join(output, 'capture-error.json'), { error: String(error), errors });
  throw error;
} finally {
  await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve));
}
