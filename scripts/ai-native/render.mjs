import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { root, walk } from '../lib.mjs';
import gate from '../png-visual-gate.cjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function fail(code, message, exitCode = 4) { throw Object.assign(new Error(message), { code, exitCode }); }
const namedViews = { front: [Math.PI / 2, Math.PI / 2], side: [0, Math.PI / 2],
  back: [-Math.PI / 2, Math.PI / 2], 'three-quarter': [Math.PI / 4, 1.1] };

/** Receives an already validated/compiled source snapshot; never rereads user data. */
export async function renderRecipe(input, options, runtimeVersion) {
  if (!options.out || /^[a-z][a-z\d+.-]*:\/\//i.test(options.out)) fail('InvalidOutput', 'Provide --out <local-directory>', 2);
  const views = (options.views ?? 'front,side,back,three-quarter').split(',');
  if (views.some(view => !Object.hasOwn(namedViews, view)) || new Set(views).size !== views.length) fail('InvalidViews', 'Use unique front,side,back,three-quarter views', 2);
  const time = Number(options.time ?? 0), clip = options.clip;
  if (!Number.isFinite(time) || time < 0 || time > 60 || (!clip && time !== 0)) fail('InvalidPose', 'Time requires a clip and must be in [0,60] seconds', 2);
  if (clip && !input.asset.recipe.clips.some(item => item.id === clip)) fail('UnknownClip', 'Requested clip does not exist', 2);
  const dist = path.join(root, 'examples/character/dist');
  if (!fs.existsSync(path.join(dist, 'index.html'))) fail('MissingPreviewBuild', 'Run npm run build before rendering', 5);
  const bundleFiles = walk(dist).filter(file => /\.(js|html)$/.test(file));
  const bundleHash = hash(bundleFiles.map(file => path.relative(dist, file) + ':' + hash(fs.readFileSync(file))).join('\n'));
  const sourceHash = hash(input.text);
  const server = await preview({ root: path.join(root, 'examples/character'), configFile: false,
    logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
  let browser, page, destination;
  const errors = [], captures = [];
  const write = (name, bytes) => {
    const file = path.join(destination, name);
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile()) fail('UnsafeOutput', 'Output artifacts must be regular files', 2);
      if (!options.force) fail('OutputExists', 'Output already exists; choose another directory or --force', 2);
    }
    fs.writeFileSync(file, bytes, { flag: options.force ? 'w' : 'wx' });
    return file;
  };
  try {
    const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    const executablePath = process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined);
    const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
    try { browser = await chromium.launch({ headless: true, executablePath, args, timeout: 15000 }); }
    catch { fail('BrowserUnavailable', 'Install Playwright Chromium or provide a working TOWER_CHROME executable', 5); }
    page = await browser.newPage({ viewport: { width: 1280, height: 960 }, deviceScaleFactor: 1 });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error' || /GPUValidationError|Invalid ShaderModule|Invalid RenderPipeline/i.test(message.text())) errors.push(message.text()); });
    page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
    page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?review=neutral-v1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.body.dataset.characterReady && window.__voxkeraDiagnostics?.().ready, null, { timeout: 30000 });
    const previousRevision = await page.evaluate(() => Number(document.body.dataset.characterRevision));
    if (!Number.isFinite(previousRevision) || previousRevision < 1) fail('StalePreviewBuild', 'Rebuild the Example to include source-revision readiness', 5);
    await page.locator('#character-import').setInputFiles({ name: 'recipe.json', mimeType: 'application/json', buffer: Buffer.from(input.text) });
    await page.waitForFunction(({ revision, id }) => Number(document.body.dataset.characterRevision) > revision
      && document.body.dataset.characterReady === id && window.__voxkeraDiagnostics?.().ready,
    { revision: previousRevision, id: input.asset.recipe.id }, { timeout: 30000 });
    assert.equal(await page.locator('#character-errors').textContent(), '');
    assert.equal(await page.getAttribute('body', 'data-review-profile'), 'neutral-v1');
    await page.locator('#character-play').uncheck();
    await page.locator('#character-clip').selectOption(clip ?? '');
    if (clip) await page.locator('#character-time').evaluate((element, time) => {
      element.value = String(time); element.dispatchEvent(new Event('input', { bubbles: true }));
    }, time);
    await page.locator('#viewport-options > summary').click();
    await page.locator('#character-resolution').selectOption('0');
    const renderer = await page.locator('canvas').evaluate(canvas => {
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return { version: gl.getParameter(gl.VERSION), renderer: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) };
    });
    const profile = { version: 'neutral-v1', viewport: { width: 1280, height: 960 }, deviceScaleFactor: 1, pixelHeight: 0,
      background: [.18, .20, .23, 1], keyIntensity: .6, fillIntensity: 1, fillGroundColor: [.8, .8, .8],
      framing: 'current-pose-bounds-diagonal-1.2',
      browserVersion: browser.version(), renderer, args, bundleHash, views: views.map(name => ({ name, alpha: namedViews[name][0], beta: namedViews[name][1] })),
      pose: clip ? { clip, time } : 'rest' };
    const profileHash = hash(JSON.stringify(profile));
    const parent = path.resolve(options.out, sourceHash);
    fs.mkdirSync(parent, { recursive: true });
    const realParent = fs.realpathSync(parent);
    destination = path.join(realParent, profileHash);
    if (fs.existsSync(destination)) {
      if (fs.lstatSync(destination).isSymbolicLink()) fail('UnsafeOutput', 'Review directory must not be a symlink', 2);
      if (!options.force) fail('OutputExists', 'Output already exists; choose another directory or --force', 2);
      const oldManifest = path.join(destination, 'summary.json');
      if (fs.existsSync(oldManifest)) {
        if (fs.lstatSync(oldManifest).isSymbolicLink()) fail('UnsafeOutput', 'Review manifest must not be a symlink', 2);
        fs.unlinkSync(oldManifest);
      }
    } else fs.mkdirSync(destination);
    for (const view of views) {
      await page.locator('#character-view').selectOption(view);
      const frame = await page.evaluate(() => window.__voxkeraDiagnostics().frames);
      await page.waitForFunction(frame => window.__voxkeraDiagnostics().frames > frame + 3 && window.__voxkeraDiagnostics().ready, frame);
      const canvas = page.locator('canvas'), bounds = await canvas.boundingBox(), png = await canvas.screenshot();
      const pixels = gate.visualGate(png, bounds, { minColors: 2 });
      const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
      assert.equal(width, Math.round(bounds.width)); assert.equal(height, Math.round(bounds.height));
      captures.push({ view, path: write(`${view}.png`, png), width, height, sha256: hash(png), nonblank: pixels });
    }
    const downloadEvent = page.waitForEvent('download'); await page.locator('#character-export').click();
    const download = await downloadEvent;
    const exported = fs.readFileSync(await download.path(), 'utf8');
    assert.deepEqual(JSON.parse(exported), input.asset.recipe, 'Example import/export changed semantic source');
    assert.match(await page.locator('#character-validation').textContent(), new RegExp(`${input.asset.metrics.voxels} voxels`));
    await page.evaluate(() => window.__voxkeraDispose()); assert.deepEqual(errors, []);
    write('recipe.json', input.text);
    const result = { ...input.report, stage: 'render', rendered: true, visualStatus: 'notEvaluated',
      sourceHash, runtimeVersion, profileHash, profile, captures, importedAndExportedWithoutLoss: true,
      testedWorkspace: root, output: destination, consoleErrors: errors, manifest: path.join(destination, 'summary.json') };
    write('summary.json', JSON.stringify(result, null, 2) + '\n');
    return result;
  } catch (error) {
    if (destination && fs.existsSync(destination) && error.code !== 'OutputExists' && error.code !== 'UnsafeOutput') {
      try { write('failure.json', JSON.stringify({ ok: false, sourceHash, rendered: false, error: String(error), errors }, null, 2) + '\n'); } catch { /* Preserve original failure. */ }
    }
    throw error;
  } finally {
    await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve));
  }
}
