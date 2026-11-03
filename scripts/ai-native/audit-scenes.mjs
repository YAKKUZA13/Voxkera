// Read-only Tower audit. Authored scene content stays in its consumer repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { root, run } from '../lib.mjs';
import gate from '../png-visual-gate.cjs';

const tower = fs.realpathSync(path.resolve(process.argv[2] ?? '../Tower'));
const tag = process.argv[3] ?? 'e4-01-baseline';
if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(tag)) throw new Error('Use a simple unique output tag');
const output = path.join(root, 'artifacts/ai-native', tag);
if (fs.existsSync(output)) throw new Error('Refusing to overwrite baseline; choose another tag');
fs.mkdirSync(output, { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const git = args => { const result = spawnSync('git', args, { cwd: tower, encoding: 'utf8', windowsHide: true }); if (result.status) throw new Error(result.stderr); return result.stdout.trim(); };
const files = ['package-lock.json', 'packages/voxel-lab/index.html', 'packages/voxel-lab/src/main.ts',
  'packages/voxel-lab/src/scenes/ritual-lab.ts', 'packages/voxel-lab/src/fixtures/procedural-sanctum.ts',
  'packages/voxel-lab/src/fixtures/ritual-sanctum.ts', 'packages/voxel-lab/src/fixtures/ritual-caster.ts'];
for (const file of ['packages/voxel-lab/src/fixtures/sanctum-presets.ts', 'packages/voxel-lab/src/scenes/ritual-stage-preset.ts',
  'packages/voxel-lab/src/scenes/scene-manifest.ts', 'packages/voxel-lab/src/scenes/scene-manifest-runtime.ts',
  'packages/voxel-lab/src/scenes/scene-outliner.ts', 'packages/voxel-lab/src/scenes/scene-outliner.css']) if (fs.existsSync(path.join(tower, file))) files.push(file);
const sourceHashes = Object.fromEntries(files.map(file => [file, sha(fs.readFileSync(path.join(tower, file)))]));
const report = JSON.parse(run(['--import', 'tsx', '--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import { createHash } from 'node:crypto';
  import { generateProceduralSanctum } from './packages/voxel-lab/src/fixtures/procedural-sanctum.ts';
  import { validateSceneKit } from '@voxkera/engine-scene';
  const options = {seed:1337,particleCount:120,density:.72};
  const spec = generateProceduralSanctum(options), again = generateProceduralSanctum(options);
  assert.deepEqual(again, spec); const result = validateSceneKit(spec); assert.ok(result.ok, JSON.stringify(result));
  assert.notDeepEqual(generateProceduralSanctum({...options,seed:1338}), spec);
  const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  console.log(JSON.stringify({options,spec,specHash:hash(spec),validation:result,
    defaultHash:hash(generateProceduralSanctum()),sameSeedDeterministic:true,differentSeedChangesOutput:true}));
`], tower));
fs.writeFileSync(path.join(output, 'scene-spec.json'), JSON.stringify(report.spec, null, 2) + '\n');
delete report.spec;
const errors = []; let server, browser;
try {
  server = await createServer({ root: path.join(tower, 'packages/voxel-lab'), configFile: false, logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: true, open: false } }); await server.listen();
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  browser = await chromium.launch({ headless: true, executablePath: process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('response', response => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?backend=webgl#ritual`, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForFunction(() => window.__ritualReady && window.__labDiagnostics?.().ready && window.__labDiagnostics().frames > 20, null, { timeout: 60000 });
  assert.equal(await page.locator('#ritual-seed').inputValue(), '1337');
  assert.equal(await page.locator('#ritual-particles').inputValue(), '120');
  const controls = await page.locator('#tab-content input').evaluateAll(inputs => Object.fromEntries(inputs.map(input => [input.id, { value: input.value, initialAttribute: input.getAttribute('value'), step: input.getAttribute('step') }])));
  assert.equal(Number(await page.locator('#stat-vox').textContent()), report.validation.metrics.nodes);
  assert.equal(Number(await page.locator('#stat-tri').textContent()), report.validation.metrics.estimatedTriangles);
  const captures = [];
  for (const view of ['reference', 'opposite', 'top']) {
    const frame = await page.evaluate(view => { window.__setRitualView(view); return window.__labDiagnostics().frames; }, view);
    await page.waitForFunction(frame => window.__labDiagnostics().frames > frame + 4, frame);
    const file = path.join(output, `${view}.png`); await page.locator('#canvas').screenshot({ path: file });
    const rect = await page.locator('#canvas').boundingBox();
    captures.push({ view, file: `${view}.png`, sha256: sha(fs.readFileSync(file)), gate: gate.visualGate(fs.readFileSync(file), rect) });
  }
  let presetSwitch;
  if (await page.locator('#ritual-preset').count()) {
    assert.equal(await page.locator('#ritual-density').inputValue(), '0.72');
    await page.locator('#ritual-preset').selectOption('sparse');
    const sparse = Number(await page.locator('#stat-vox').textContent()); assert.notEqual(sparse, report.validation.metrics.nodes);
    await page.locator('#ritual-preset').selectOption('reference');
    assert.equal(Number(await page.locator('#stat-vox').textContent()), report.validation.metrics.nodes);
    const frame = await page.evaluate(() => { window.__setRitualView('reference'); return window.__labDiagnostics().frames; });
    await page.waitForFunction(frame => window.__labDiagnostics().frames > frame + 4, frame);
    const restored = await page.locator('#canvas').screenshot(); assert.equal(sha(restored), captures[0].sha256, 'Preset round-trip must restore the same rendered pixels');
    presetSwitch = { sparseNodes: sparse, restoredReferencePixels: true, densityControlMatchesSource: true };
  }
  const diagnostics = await page.evaluate(() => window.__labDiagnostics());
  assert.deepEqual(errors, []);
  for (const file of files) assert.equal(sha(fs.readFileSync(path.join(tower, file))), sourceHashes[file], 'Audited source changed during capture');
  const manifest = { ok: true, stage: 'ritual read-only audit', captureTag: tag, tower, towerCommit: git(['rev-parse', 'HEAD']), towerStatus: git(['status', '--short']),
    sourceHashes, node: process.version, os: `${os.platform()} ${os.release()}`, browser: browser.version(), viewport: { width: 1600, height: 900, dpr: 1 },
    ...report, controls, presetSwitch, captures, diagnostics, visualStatus: 'captured; human fidelity review pending',
    timingNote: 'Existing host diagnostics under software rendering; not a controlled performance benchmark or GPU certification.' };
  fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`PASS ritual audit: same-seed scene validation and 3 nonblank Tower captures; ${report.validation.metrics.nodes} nodes; ${output}`);
} catch (error) {
  fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ ok: false, error: String(error), errors, sourceHashes }, null, 2) + '\n'); throw error;
} finally { await browser?.close(); await server?.close(); }
