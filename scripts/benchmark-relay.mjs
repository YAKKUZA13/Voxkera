import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';
import { root, walk } from './lib.mjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' },
  models: { type: 'boolean' },
  terrain: { type: 'boolean' },
  diagnostics: { type: 'boolean' },
  'compare-meshing': { type: 'boolean' },
  'compare-buffers': { type: 'boolean' },
  'compare-incremental': { type: 'boolean' },
  'compare-scheduler': { type: 'boolean' },
  'compare-upload': { type: 'boolean' },
  workers: { type: 'string' },
  angle: { type: 'string' },
  channel: { type: 'string' },
  browser: { type: 'string' },
  software: { type: 'boolean' },
  blocks: { type: 'string' },
  imports: { type: 'string' },
  repeats: { type: 'string' },
  restarts: { type: 'string' },
  output: { type: 'string' },
} });
function positiveInt(option, fallback) {
  const value = values[option] ?? String(fallback);
  assert.match(value, /^[1-9]\d*$/, `--${option} must be a positive integer`);
  assert.ok(Number.isSafeInteger(Number(value)), `--${option} is too large`);
  return Number(value);
}
assert.ok(!(values.models && values.terrain), 'Select a single benchmark scenario');
assert.ok(!values.diagnostics || values.terrain, '--diagnostics requires the terrain benchmark');
assert.ok(!values['compare-meshing'] || (values.terrain && values.diagnostics), 'Meshing comparisons require terrain diagnostics');
assert.ok(!values['compare-buffers'] || (values.terrain && values.diagnostics && !values['compare-meshing']),
  'Buffer comparisons require terrain diagnostics and their own replay');
assert.ok(!values['compare-incremental'] || (values.terrain && values.diagnostics && !values['compare-meshing'] && !values['compare-buffers']),
  'Incremental comparisons require terrain diagnostics and their own replay');
assert.ok(!values['compare-scheduler'] || (values.terrain && values.diagnostics && !values['compare-meshing'] &&
  !values['compare-buffers'] && !values['compare-incremental']), 'Scheduler comparisons require terrain diagnostics and their own replay');
assert.ok(!values['compare-upload'] || (values.terrain && values.diagnostics && !values['compare-meshing'] &&
  !values['compare-buffers'] && !values['compare-incremental'] && !values['compare-scheduler']),
  'Upload comparisons require terrain diagnostics and their own replay');
const settings = {
  blocks: positiveInt('blocks', values.smoke ? 1 : 7),
  viewport: { width: 1280, height: 800 },
};
if (values.terrain) {
  const terrainCases = ['empty', 'solid', 'checkerboard', 'mixed'].map(fixture => ({ fixture, side: 16 }));
  if (!values.smoke) terrainCases.push({ fixture: 'mixed', side: 32 });
  Object.assign(settings, {
    terrainCases, seed: 417, checkEachEdit: Boolean(values.smoke), diagnostics: Boolean(values.diagnostics),
    motionSteps: values.smoke ? { walk: 10, sprint: 4, teleport: 4, oscillate: 6 } : { walk: 36, sprint: 12, teleport: 6, oscillate: 18 },
    brushSteps: values.smoke ? 5 : 10,
  });
  if (values['compare-meshing'] || values['compare-buffers'] || values['compare-scheduler']) {
    settings.workers = positiveInt('workers', 4);
    assert.ok([2, 4].includes(settings.workers), 'Use --workers=2 or --workers=4');
    settings.compareMeshing = Boolean(values['compare-meshing']);
    settings.compareBuffers = Boolean(values['compare-buffers']);
    settings.compareScheduler = Boolean(values['compare-scheduler']);
    settings.smoke = Boolean(values.smoke);
    settings.batchSizes = values.smoke ? [1, 4] : [1, 2, 3, 4, 8, 16];
    settings.batchProfiles = values.smoke ? [{ fixture: 'mixed', side: 16 }] : [
      { fixture: 'empty', side: 16 }, { fixture: 'mixed', side: 16 },
      { fixture: 'mixed', side: 32 }, { fixture: 'sparse', side: 64 },
    ];
    if (settings.compareBuffers) {
      settings.batchSizes = [1, 4];
      settings.batchProfiles = values.smoke ? [{ fixture: 'mixed', side: 16 }]
        : [{ fixture: 'mixed', side: 16 }, { fixture: 'mixed', side: 32 }];
    }
    if (settings.compareScheduler) {
      settings.batchSizes = values.smoke ? [1, 4] : [1, 4, 8];
      settings.batchProfiles = [{ fixture: 'mixed', side: 16 }, { fixture: 'mixed', side: 32 }];
      if (!values.smoke) settings.batchProfiles.push({ fixture: 'sparse', side: 64 });
    }
  }
  if (values['compare-incremental']) {
    settings.compareIncremental = true;
    settings.smoke = Boolean(values.smoke);
    settings.workers = positiveInt('workers', 4);
    assert.ok([2, 4].includes(settings.workers), 'Use --workers=2 or --workers=4');
    settings.brushSteps = settings.smoke ? 2 : 6;
    settings.terrainCases = [{ fixture: 'mixed', side: 32 }, { fixture: 'solid', side: 16 }];
    settings.backend = 'transfer-exact';
  }
  if (values['compare-upload']) {
    settings.compareUpload = true;
    settings.smoke = Boolean(values.smoke);
    settings.workers = positiveInt('workers', 4);
    assert.ok([2, 4].includes(settings.workers), 'Use --workers=2 or --workers=4');
    settings.brushSteps = values.smoke ? 5 : 18;
  }
} else {
  settings.imports = positiveInt('imports', values.smoke ? 2 : 16);
  if (values.models) settings.batchRepeats = positiveInt('repeats', values.smoke ? 1 : 8);
  else Object.assign(settings, { restarts: positiveInt('restarts', values.smoke ? 2 : 8), idleFrames: values.smoke ? 6 : 60 });
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const browsers = { chromium, firefox, webkit };
const browserName = values.browser ?? 'chromium';
assert.ok(Object.hasOwn(browsers, browserName), 'Use --browser=chromium, firefox, or webkit');
assert.ok(browserName === 'chromium' || (!values.channel && !values.software && !values.angle && !values.diagnostics),
  '--channel, --software, --angle and --diagnostics require Chromium');
assert.ok(!values.angle || (['gl', 'd3d11'].includes(values.angle) && !values.software), 'Use --angle=gl or --angle=d3d11 without --software');
const scenario = values.terrain ? 'terrain' : values.models ? 'models' : 'relay';
const { label, directory, asset } = {
  terrain: { label: 'Voxkera terrain', directory: 'terrain' },
  models: { label: 'Voxkera models', directory: 'character', asset: 'characters/black-gold-knight.json' },
  relay: { label: 'Copper Relay', directory: 'asset-game', asset: 'assets/studio-owl.json' },
}[scenario];
const app = path.join(root, 'examples', directory);
const dist = path.join(app, 'dist');
const assetBytes = asset ? readFileSync(path.join(dist, asset)) : undefined;
const assetHash = assetBytes ? sha256(assetBytes) : undefined;
const modelReplay = values.models ? await import('./benchmark-models.mjs') : undefined;
const models = modelReplay?.modelFixtures(assetBytes);
const terrainReplay = values.terrain ? await import('./benchmark-terrain.mjs') : undefined;
const uploadReplay = settings.compareUpload ? await import('./benchmark-terrain-upload.mjs') : undefined;
const files = Object.fromEntries(walk(dist).map(file => [
  path.relative(dist, file).split(path.sep).join('/'), sha256(readFileSync(file)),
]));
const artifactScenario = settings.compareUpload ? 'terrain-upload' : settings.compareScheduler ? 'scheduler' : settings.compareIncremental ? 'incremental'
  : settings.compareBuffers ? 'mesh-buffers' : settings.compareMeshing ? 'meshing' : scenario;
const artifacts = path.resolve(root, values.output ?? `artifacts/optimization/${artifactScenario}`);
mkdirSync(artifacts, { recursive: true });
const output = mkdtempSync(path.join(artifacts, 'run-'));
const rawPath = path.join(output, 'trace.ndjson');
const totals = new Map();
const blocks = [];

function sample(metric, value) {
  assert.ok(Number.isFinite(value) && value >= 0, `Invalid sample for ${metric}: ${value}`);
  if (!totals.has(metric)) totals.set(metric, []);
  totals.get(metric).push(value);
}

const phases = {
  startup: ['start', 'assets-fetched', 'core-hashed', 'core-decoded', 'core-validated', 'core-compiled',
    'core-template-created', 'hashed', 'decoded', 'validated', 'compiled',
    'template-created', 'accepted', 'ready-render'],
  import: ['start', 'file-read', 'hashed', 'cache-hit', 'accepted', 'ready-render'],
  restart: ['start', 'accepted', 'ready-render'],
  input: ['start', 'input-rendered'],
  dispose: ['start', 'disposed'],
};
const resourceKeys = ['meshes', 'nodes', 'materials', 'geometries', 'instances', 'coreInstances'];
const counts = event => Object.fromEntries(resourceKeys.map(key => [key, event[key]]));

async function replay(browser, url, block) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors = [], events = [];
  let timeOrigin, longTasksSupported;
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  const drain = async () => {
    const batch = await page.evaluate(() => window.__relayTrace.drain());
    assert.equal(batch.dropped, 0, 'Trace buffer overflowed');
    timeOrigin = batch.timeOrigin;
    longTasksSupported = batch.longTasksSupported;
    events.push(...batch.events);
  };
  async function waitForTask(operation, expected, after = 0) {
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      await drain();
      assert.deepEqual(errors, []);
      const start = events.find(event => event.task > after && event.phase === 'start' && event.operation === operation);
      if (start) {
        const stages = events.filter(event => event.task === start.task);
        const terminal = stages.at(-1);
        if (['failed', 'cancelled', 'superseded'].includes(terminal.phase) || terminal.phase === expected.at(-1)) {
          assert.deepEqual(stages.map(event => event.phase), expected, operation);
          for (let i = 1; i < stages.length; i++) {
            sample(`${operation}.${stages[i].phase}Ms`, stages[i].at - start.at);
            assert.ok(stages[i].at >= stages[i - 1].at, `Out-of-order timestamp for ${operation}`);
          }
          return Object.fromEntries(stages.map(event => [event.phase, event]));
        }
      }
      await delay(25);
    }
    throw new Error(`Timed out waiting for ${operation} in block ${block}`);
  }
  const getState = () => page.evaluate(() => window.__relay.state());
  async function checkScene(accepted, startupResources) {
    const state = await getState();
    assert.equal(accepted.hash, assetHash);
    assert.equal(state.sourceHash, assetHash);
    assert.equal(state.instances, 3);
    assert.equal(state.geometryShared, true, 'Couriers must share the template geometry');
    assert.deepEqual(counts(accepted), startupResources, 'Scene resource counts changed');
    return state;
  }

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const startup = await waitForTask('startup', phases.startup);
    const resources = counts(startup.accepted);
    await checkScene(startup.accepted, resources);
    const idleStart = await page.evaluate(count => new Promise(resolve => {
      let frames = 0, start;
      function frame(at) {
        start ??= at;
        if (++frames > count) resolve(start);
        else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }), settings.idleFrames);
    await drain();
    const idleFrames = events.filter(event => event.phase === 'frame' && event.at > idleStart).slice(1, settings.idleFrames);
    assert.equal(idleFrames.length, settings.idleFrames - 1);
    for (const frame of idleFrames) {
      sample('idle.intervalMs', frame.intervalMs);
      sample('idle.renderCallMs', frame.durationMs);
    }

    let task = startup.start.task;
    const fixture = { name: 'studio-owl.json', mimeType: 'application/json', buffer: assetBytes };
    for (let i = 0; i < settings.imports; i++) {
      await page.locator('#asset-import').setInputFiles(fixture);
      const attempt = await waitForTask('import', phases.import, task);
      await checkScene(attempt.accepted, resources);
      const gaps = events.filter(event => event.phase === 'frame' && event.intervalMs !== undefined &&
        event.at >= attempt.start.at && event.at <= attempt['ready-render'].at).map(event => event.intervalMs);
      assert.ok(gaps.length, 'Import should include a render loop sample');
      sample('import.maxFrameGapMs', Math.max(...gaps));
      task = attempt.start.task;
    }
    for (let i = 0; i < settings.restarts; i++) {
      await page.locator('#restart').click();
      const restart = await waitForTask('restart', phases.restart, task);
      const state = await checkScene(restart.accepted, resources);
      assert.deepEqual(state.delivered, []);
      assert.equal(state.carrying, null);
      await page.keyboard.down('ArrowUp');
      try {
        const input = await waitForTask('input', phases.input, restart.start.task);
        task = input.start.task;
        assert.equal(input.start.code, 'ArrowUp');
        sample('input.eventToRenderMs', input['input-rendered'].at - input.start.eventAt);
        const moved = await getState();
        assert.ok(Math.hypot(moved.position.x - state.position.x, moved.position.z - state.position.z) > 0);
        assert.deepEqual(moved.camera, state.camera, 'Movement input must preserve camera orientation');
      } finally {
        await page.keyboard.up('ArrowUp');
      }
    }
    if (values.smoke) {
      await page.locator('#asset-import').setInputFiles({ ...fixture, buffer: Buffer.from('{') });
      const invalid = await waitForTask('import', ['start', 'file-read', 'hashed', 'decoded', 'failed'], task);
      task = invalid.start.task;
      assert.ok(await page.locator('#load-error').textContent());
      const state = await getState();
      assert.equal(state.sourceHash, assetHash);
      assert.equal(state.geometryShared, true);
      for (const key of resourceKeys.filter(key => key !== 'coreInstances')) assert.equal(state[key], resources[key]);
    }
    await page.evaluate(() => window.__relay.dispose());
    const dispose = await waitForTask('dispose', phases.dispose, task);
    assert.deepEqual(counts(dispose.disposed), Object.fromEntries(resourceKeys.map(key => [key, 0])));
    return { block, resources, idleSamples: idleFrames.length, longTasksSupported,
      longTasks: events.filter(event => event.phase === 'long-task').length };
  } finally {
    appendFileSync(rawPath, [
      JSON.stringify({ block, timeOrigin, longTasksSupported, errors }),
      ...events.map(event => JSON.stringify({ block, ...event })),
    ].join('\n') + '\n');
    await context.close();
  }
}

const commitAtRun = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const sourcePaths = ['packages', 'examples', 'scripts', 'package.json', 'package-lock.json'];
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const sourceFiles = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...sourcePaths])
  .split('\0').filter(Boolean).sort();
const sourceHash = sha256(sourceFiles.map(file => `${file}\0${sha256(readFileSync(path.join(root, file)))}\n`).join(''));
const sourceDirty = Boolean(git(['status', '--porcelain', '--untracked-files=all', '--', ...sourcePaths]).trim());
const server = await preview({
  root: app, configFile: false, logLevel: 'silent',
  preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
});
let browser;
try {
  const args = values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : values.angle ? [`--use-angle=${values.angle}`] : [];
  browser = await browsers[browserName].launch({ channel: values.channel, headless: true, args,
    ...(browserName === 'firefox' ? { firefoxUserPrefs: { 'webgl.force-enabled': true } } : {}) });
  let renderer;
  if (browserName === 'chromium') {
    const devtools = await browser.newBrowserCDPSession();
    const { gpu } = await devtools.send('SystemInfo.getInfo');
    await devtools.detach();
    renderer = { glRenderer: gpu.auxAttributes?.glRenderer, glVendor: gpu.auxAttributes?.glVendor };
  }
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const record = row => appendFileSync(rawPath, JSON.stringify(row) + '\n');
  for (let block = 1; block <= settings.blocks; block++) {
    if (uploadReplay) {
      blocks.push(await uploadReplay.replayUploadComparison(browser, origin, block, settings, sample, record, output));
    } else if (settings.compareIncremental) {
      blocks.push(await terrainReplay.replayIncrementalComparison(browser, origin, block, settings, sample, record, output));
    } else if (settings.compareMeshing || settings.compareBuffers || settings.compareScheduler) {
      blocks.push(await terrainReplay.replayMeshingComparison(browser, origin, block, settings, sample, record, output));
    }
    else if (terrainReplay) blocks.push(await terrainReplay.replayTerrain(browser, origin, block, settings, sample, record, output));
    else if (models) blocks.push(await modelReplay.replayModels(browser, origin, block, settings, models, sample, record));
    else blocks.push(await replay(browser, `${origin}/?game-test=1&replay-trace=1`, block));
    console.log(`${label} block ${block}/${settings.blocks} passed`);
  }
  const metrics = Object.fromEntries([...totals].map(([name, values]) => {
    values.sort((a, b) => a - b);
    const percentile = q => values[Math.ceil(values.length * q) - 1];
    return [name, { n: values.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) }];
  }));
  const summary = {
    schemaVersion: 2, recordedAt: new Date().toISOString(), commitAtRun, sourceHash, sourceDirty, files, assetHash, settings,
    ...(models ? { canonicalAssetHash: models.canonicalHash } : {}),
    ...(settings.compareMeshing || settings.compareBuffers || settings.compareIncremental || settings.compareScheduler ? {
      paired: terrainReplay.summarizeMeshingComparisons(blocks, settings.compareIncremental ? 'full' : settings.compareBuffers ? 'transfer' : 'scalar'),
    } : {}),
    ...(settings.compareScheduler ? { pairedAgainstTransfer: terrainReplay.summarizeMeshingComparisons(blocks, 'transfer-exact') } : {}),
    ...(uploadReplay ? { paired: uploadReplay.summarizeUploadComparisons(blocks) } : {}),
    environment: {
      node: process.version, os: os.version(), arch: os.arch(), cpu: os.cpus()[0]?.model,
      browser: browserName, browserVersion: browser.version(), channel: values.channel ?? 'playwright', args, ...renderer,
    },
    blocks, metrics,
  };
  writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`${label} replay passed. Evidence: ${output}`);
} catch (error) {
  console.error(`Partial evidence: ${output}`);
  throw error;
} finally {
  try {
    await browser?.close();
  } finally {
    await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  }
}
