import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { CHARACTER_LIMITS, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { root, walk } from './lib.mjs';
import { modelFixtures } from './benchmark-models.mjs';
import { installRenderProbe } from './m0-r1-render-probe.mjs';
import { createBrowserMemoryProbe } from './browser-memory.mjs';
import { collectRuntimeProfile } from './runtime-model-profiles.mjs';

const { values } = parseArgs({ options: { smoke: { type: 'boolean' }, profiles: { type: 'boolean' }, memory: { type: 'boolean' },
  baseline: { type: 'string' }, channel: { type: 'string' }, output: { type: 'string' } } });
const baseline = path.resolve(root, values.baseline ?? '../vox-15-v07');
const modes = ['v07', 'sync-check', 'worker-2', 'worker-4'];
const asyncModes = modes.slice(2);
const blocks = values.smoke ? 1 : 7, repeats = values.smoke ? 1 : 4;
const target = 'de2377e13e65f408c20b0e80b7dac939940d1fbe';
const suites = ['owl-1', 'classic-16', 'topology-16', 'shared-16', 'relay-hit', 'relay-miss', 'mixed-16'];
const artifacts = path.resolve(root, values.output ?? 'artifacts/runtime-models');
mkdirSync(artifacts, { recursive: true });
const output = mkdtempSync(path.join(artifacts, values.profiles ? 'profiles-' : values.memory ? 'memory-' : 'run-'));
const rawPath = path.join(output, 'operations.ndjson');
const git = (directory, ...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const read = (tree, example, asset) => readFileSync(path.join(tree, 'examples', example, 'dist', asset));
const write = (name, data) => writeFileSync(path.join(output, name), JSON.stringify(data, null, 2) + '\n');
const record = row => appendFileSync(rawPath, JSON.stringify(row) + '\n');
const viewport = { width: 1280, height: 800 };
const channel = values.channel ?? 'msedge';
const reference = new Map(), rigReference = new Map();

assert.equal(git(baseline, 'rev-parse', 'HEAD'), target);
assert.equal(git(baseline, 'status', '--porcelain', '--untracked-files=no'), '');
const knight = read(baseline, 'character', 'characters/black-gold-knight.json');
const owl = read(baseline, 'asset-game', 'assets/studio-owl.json');
assert.ok(knight.equals(read(root, 'character', 'characters/black-gold-knight.json')));
assert.ok(owl.equals(read(root, 'asset-game', 'assets/studio-owl.json')));
const { variants } = modelFixtures(knight);

const topology = variants.map(({ text }, index) => {
  const recipe = JSON.parse(text);
  const rootId = recipe.parts.find(part => !part.parent).id;
  recipe.budget = { maxCandidateCells: CHARACTER_LIMITS.candidateCells, maxMeshingCells: CHARACTER_LIMITS.meshingCells,
    maxVoxels: CHARACTER_LIMITS.voxels };
  for (let j = 0; j <= index % 4; j++) {
    const pivot = [22 + j * 3, 35 + j * 6, 2 + j * 3];
    recipe.parts.push({ id: `branch-${j}`, parent: j && index % 2 ? `branch-${j - 1}` : rootId, pivot,
      shapes: [{ kind: 'ellipsoid', center: pivot, radii: [2 + index % 5, 2 + (index + j) % 4, 2 + (index >> 2)], color: 'armor' }] });
  }
  return JSON.stringify(recipe);
});

const sources = { 'classic-16': variants.map(variant => variant.text), 'topology-16': topology,
  'shared-16': [variants[0].text], 'owl-1': [owl.toString('utf8')] };
const owlMisses = Array.from({ length: 5 }, (_, i) => {
  const recipe = JSON.parse(owl.toString('utf8'));
  recipe.palette[0].color[0] = (25 + i) / 100;
  return Buffer.from(JSON.stringify(recipe));
});

const expandedComparison = topology.map(text => {
  const parsed = loadCharacterRecipe(text);
  assert.ok(parsed.ok, JSON.stringify(parsed.errors));
  const compiled = compileCharacterAsset(parsed.recipe);
  assert.ok(compiled.ok, JSON.stringify(compiled.errors));
  const started = performance.now();
  structuredClone(compiled.asset.character);
  return { recipeBytes: Buffer.byteLength(text), expandedJsonBytes: Buffer.byteLength(JSON.stringify(compiled.asset.character)),
    nodeExpandedCloneMs: performance.now() - started, voxels: compiled.asset.metrics.voxels };
});

function paceFrames() {
  const native = window.requestAnimationFrame.bind(window);
  const pending = new Map();
  let serial = 0, scheduled = false, due = 0;
  const period = 1000 / 60;
  function tick(stamp) {
    if (stamp + .25 < due) { native(tick); return; }
    scheduled = false;
    due = Math.max(due + period, stamp + period - 5);
    const ready = [...pending.keys()];
    for (const id of ready) {
      const task = pending.get(id);
      pending.delete(id);
      task?.(stamp);
    }
  }
  window.requestAnimationFrame = callback => {
    pending.set(++serial, callback);
    if (!scheduled) { scheduled = true; native(tick); }
    return serial;
  };
  window.cancelAnimationFrame = id => { pending.delete(id); };
}

const servers = [];
async function serve(tree, example, terrain) {
  const app = await preview({ root: path.join(tree, 'examples', example), configFile: false, logLevel: 'silent',
    base: example === 'terrain' ? '/terrain/' : '/',
    preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false, proxy: terrain ? { '/terrain': terrain } : undefined } });
  servers.push(app);
  return `http://127.0.0.1:${app.httpServer.address().port}`;
}

const urls = {};
const appendMode = (mode, example) => `${urls[mode === 'v07' ? 'v07' : 'current'][example]}/?runtime-model-pipeline=${mode}`;

async function modelPage(page, mode) {
  await page.addInitScript(paceFrames);
  await page.addInitScript(installRenderProbe);
  await page.exposeBinding('__voxkeraDriveInput', async ({ page }, offset = 0) => {
    if (offset > 0) await delay(offset);
    await page.keyboard.press('KeyD');
  });
  await page.goto(`${appendMode(mode, 'character')}&model-benchmark=batch`);
  await page.waitForFunction(() => window.__voxkeraModelBatch);
}

const setSources = (page, suite) => page.evaluate(inputs => window.__voxkeraModelBatch.setSources(inputs),
  sources[suite === 'mixed-16' ? 'topology-16' : suite]);

async function mountTerrain(page) {
  await page.evaluate(async () => {
    const frame = document.createElement('iframe');
    frame.id = 'runtime-terrain';
    frame.src = '/terrain/?terrain-benchmark=1&mesh-backend=transfer-packed&mesh-workers=2';
    frame.style.cssText = 'position:fixed;bottom:0;right:0;width:320px;height:240px;pointer-events:none;border:0';
    document.body.append(frame);
  });
  await page.waitForFunction(() => document.getElementById('runtime-terrain').contentWindow.__voxkeraTerrain);
  await page.evaluate(() => document.getElementById('runtime-terrain').contentWindow.__voxkeraTerrain.reset('mixed', 32, 417, 8));
}

async function models(page, mode, suite, verify, offset = 0, phase = 'start') {
  const { batch, upload, terrain } = await page.evaluate(async ({ count, shared, verify, offset, pinned, mixed, phase }) => {
    window.__m0Render.arm();
    const drive = window.__voxkeraDriveInput;
    window.__voxkeraDriveInput = () => drive(offset);
    try {
      performance.mark('runtime-model-start');
      const terrainApi = mixed && document.getElementById('runtime-terrain').contentWindow.__voxkeraTerrain;
      let terrainPending, runningAtStart;
      if (terrainApi) {
        let finished = false;
        terrainPending = terrainApi.reset('mixed', 32, 417, 8).finally(() => { finished = true; });
        void terrainPending.catch(() => {});
        while (!finished && !terrainApi.mesherStatus().window.pool?.running) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        runningAtStart = terrainApi.mesherStatus().window.pool?.running;
      }
      const [batch, terrain] = await Promise.all([window.__voxkeraModelBatch.run(count, shared ? 'shared' : 'unique', verify, phase),
        terrainPending?.then(result => ({ ...result, origin: terrainApi.timeOrigin, runningAtStart }))]);
      performance.mark('runtime-model-stop');
      return { batch, terrain, upload: await window.__m0Render.finish(pinned ? batch.compiledAt : batch.startedAt, batch.acceptedAt) };
    } finally { window.__voxkeraDriveInput = drive; }
  }, { count: suite === 'owl-1' ? 1 : 16, shared: suite === 'shared-16', verify, offset, pinned: mode === 'v07',
    mixed: suite === 'mixed-16', phase });
  assert.equal(batch.remainingInstances, 0);
  assert.deepEqual(batch.afterDisposal, batch.baseline);
  assert.equal(batch.output.geometryBytes, upload.bytes);
  assert.ok(batch.models.every(model => model.activeMeshes === model.geometries));
  if (verify) {
    const fingerprint = { shapes: batch.fingerprints, geometry: batch.output, templates: batch.liveInstances };
    if (reference.has(suite)) assert.deepEqual(fingerprint, reference.get(suite), `${suite} on ${mode}`);
    else reference.set(suite, fingerprint);
    if (suite === 'topology-16') {
      const sizes = new Set(batch.models.map(({ vertices, triangles, geometries }) => `${vertices}:${triangles}:${geometries}`));
      assert.ok(sizes.size >= 12, 'Topology variants need differing indexed geometry sizes');
      assert.equal(new Set(batch.fingerprints.map(({ geometry }) => geometry)).size, 16);
    }
    if (batch.rigs && rigReference.has(suite)) {
      assert.deepEqual({ rigs: batch.rigs, palettes: batch.palettes }, rigReference.get(suite), `${suite} rig on ${mode}`);
    }
  }
  const { input, longTasks, frames } = batch.load;
  assert.ok(input?.renderedAt >= input?.handledAt);
  const asyncPath = asyncModes.includes(mode);
  const sum = key => batch.jobs.reduce((total, job) => total + (job.timing[key] ?? 0), 0);
  const maxFrame = Math.max(...frames.filter(frame => frame.start <= batch.readyRenderAt).map(frame => frame.intervalMs ?? 0));
  assert.ok(maxFrame > 0);
  let terrainReady, overlap, concurrentWorkerPairs;
  if (terrain) {
    assert.equal(terrain.mesher.backend, 'transfer-packed');
    assert.equal(terrain.chunks.length, 8);
    assert.ok(terrain.runningAtStart > 0);
    const delta = terrain.origin - await page.evaluate(() => performance.timeOrigin);
    terrainReady = terrain.rendered.end - terrain.startedAt;
    overlap = Math.min(batch.acceptedAt, terrain.acceptedAt + delta) - Math.max(batch.startedAt, terrain.startedAt + delta);
    // Both operations must have admitted work before either one finished.
    assert.ok(overlap > 0, `Unpaired terrain work for ${mode}`);
    concurrentWorkerPairs = batch.jobs.reduce((count, { timing }) => count + terrain.chunks.filter(chunk =>
      chunk.dispatchAt + terrain.origin < timing.preparedAt && chunk.receivedAt + terrain.origin > timing.dispatchedAt).length, 0);
    if (asyncPath) assert.ok(concurrentWorkerPairs > 0);
  }
  if (phase !== 'start') {
    assert.equal(batch.observedPhase, phase);
    assert.ok(input.at >= batch.startedAt && input.at <= batch.acceptedAt, `Input left ${phase} workload on ${mode}`);
  }
  return { suite, batch, upload, terrain, inputDelayRequested: offset, phase, timings: {
    input: input.renderedAt - input.at, handlerWait: input.handledAt - input.at,
    firstDraw: upload.firstVisibleAt === null ? null : upload.firstVisibleAt - batch.startedAt,
    ready: batch.readyRenderAt - batch.startedAt, maxFrame, longTaskMax: Math.max(0, ...longTasks.map(task => task.durationMs)),
    longTasks: longTasks.length, compile: asyncPath ? sum('compileMs') : batch.compiledAt - batch.startedAt,
    mesh: sum(asyncPath ? 'meshMs' : 'meshingMs'), pack: sum(asyncPath ? 'packMs' : 'partitionMs'),
    transport: sum('transportMs'), prepareQueue: sum('queueMs'), publishWait: sum('publishWaitMs'), submit: sum('submitMs'),
    instantiate: batch.instanceTimes?.reduce((total, value) => total + value, 0) ?? batch.acceptedAt - batch.templatesReadyAt,
    inputBytes: sum('inputBytes'), outputBytes: sum('outputBytes'), peakPreparedBytes: batch.runtime?.peakPreparedBytes ?? 0,
    peakPreparedCount: batch.runtime?.peakPreparedCount ?? 0,
    ...(terrain && { terrainReady, overlap, concurrentWorkerPairs }),
  }, inputDuringWork: input.at >= batch.startedAt && input.at <= batch.acceptedAt };
}

async function relayPage(page, mode) {
  await page.addInitScript(paceFrames);
  await page.addInitScript(installRenderProbe);
  await page.addInitScript(() => document.addEventListener('change', event => {
    if (event.target.id !== 'asset-import') return;
    window.__m0Render.arm(); document.querySelector('#game').focus();
    void window.__runtimeRelayInput();
  }, { capture: true }));
  await page.exposeBinding('__runtimeRelayInput', ({ page }) => page.keyboard.press('ArrowUp'));
  await page.goto(`${appendMode(mode, 'asset-game')}&game-test=1&replay-trace=1`);
  await page.waitForFunction(() => window.__relay?.state().sourceHash && window.__relay.state().ready);
}

async function relay(page, suite, bytes) {
  await page.evaluate(() => window.__relayTrace.drain());
  await page.locator('#asset-import').setInputFiles({ name: 'runtime-owl.json', mimeType: 'application/json', buffer: bytes });
  const events = [];
  let marks, input, rendered;
  for (let attempt = 0; attempt < 160; attempt++) {
    const batch = await page.evaluate(() => window.__relayTrace.drain());
    assert.equal(batch.dropped, 0);
    events.push(...batch.events);
    const start = events.find(event => event.operation === 'import');
    if (start) marks = Object.fromEntries(events.filter(event => event.task === start.task).map(event => [event.phase, event.at]));
    input = events.find(event => event.operation === 'input');
    rendered = events.find(event => event.task === input?.task && event.phase === 'input-rendered');
    if (marks?.['ready-render'] && rendered) break;
    await delay(12);
  }
  assert.ok(rendered && marks?.['ready-render'], JSON.stringify({ suite, marks, input }));
  const hit = suite === 'relay-hit';
  assert.equal(Number.isFinite(marks['cache-hit']), hit);
  const upload = await page.evaluate(({ from, to, frames }) => window.__m0Render.finish(from, to, frames),
    { from: marks.start, to: marks['template-created'] ?? marks['cache-hit'], frames: hit ? 0 : 6 });
  const { state, cache } = await page.evaluate(() => ({ state: window.__relay.state(), cache: window.__relay.cache() }));
  const hash = sha(bytes);
  assert.equal(state.sourceHash, hash);
  assert.equal(state.geometryShared, true);
  assert.equal(state.instances, 3);
  assert.ok(hit ? upload.bytes === 0 : upload.bytes > 0);
  const job = hit ? undefined : cache.runtimeJobs?.findLast(item => item.hash === hash)?.timings;
  const longTasks = events.filter(event => event.phase === 'long-task' && event.at <= marks['ready-render'] &&
    event.at + event.durationMs >= marks.start);
  const frames = events.filter(event => event.phase === 'frame' && event.at >= marks.start && event.at <= marks['ready-render']);
  return { suite, marks, state, events, upload, job, timings: {
    input: rendered.at - input.eventAt, handlerWait: input.at - input.eventAt,
    firstDraw: upload.firstVisibleAt === null ? null : upload.firstVisibleAt - marks.start,
    ready: marks['ready-render'] - marks.start, maxFrame: Math.max(0, ...frames.map(frame => frame.intervalMs ?? 0)),
    longTaskMax: Math.max(0, ...longTasks.map(task => task.durationMs)), longTasks: longTasks.length,
    compile: job?.compileMs ?? (marks.compiled && marks.validated ? marks.compiled - marks.validated : 0),
    mesh: job?.meshMs ?? null, pack: job?.packMs ?? null, submit: job?.submitMs ?? null,
    transport: job?.transportMs ?? 0, publishWait: job?.publishWaitMs ?? 0, inputBytes: job?.inputBytes ?? 0,
    outputBytes: job?.outputBytes ?? 0, peakPreparedBytes: cache.runtime?.peakPreparedBytes ?? 0,
    peakPreparedCount: cache.runtime?.peakPreparedCount ?? 0,
  }, inputDuringWork: input.eventAt >= marks.start && input.eventAt <= marks.accepted };
}

async function inPage(browser, visit) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const value = await visit(page);
    assert.deepEqual(errors, []);
    return value;
  } finally { await context.close(); }
}

async function controls(browser) {
  await inPage(browser, async page => {
    await modelPage(page, 'sync-check');
    for (const suite of suites.filter(item => sources[item])) {
      await setSources(page, suite);
      const row = await models(page, 'sync-check', suite, true);
      rigReference.set(suite, { rigs: row.batch.rigs, palettes: row.batch.palettes });
    }
  });
  for (const mode of asyncModes) await inPage(browser, async page => {
    await modelPage(page, mode);
    await setSources(page, 'topology-16');
    const aborted = await page.evaluate(() => window.__voxkeraModelBatch.cancelRuntime(false));
    assert.ok(aborted.active.active > 0 && aborted.settled.every(state => state === 'rejected'));
    assert.deepEqual(aborted.after, aborted.before);
    assert.equal(aborted.state.preparedBytes + aborted.state.active + aborted.state.waiting, 0);
    await setSources(page, 'owl-1');
    await models(page, mode, 'owl-1', true);
    await setSources(page, 'topology-16');
    const replaced = await page.evaluate(() => window.__voxkeraModelBatch.cancelRuntime(true));
    assert.ok(replaced.disposed && replaced.settled.every(state => state === 'rejected'));
    assert.ok(Object.values(replaced.after).every(value => value === 0));
    assert.equal(replaced.state.workersStarted, replaced.state.workersStopped);
    assert.equal(replaced.state.preparedBytes + replaced.state.active + replaced.state.waiting, 0);
    record({ operation: 'lifecycle', mode, aborted, replaced });
  });
  await inPage(browser, async page => {
    await modelPage(page, 'worker-2');
    await page.evaluate(texts => window.__voxkeraModelBatch.setSources(texts), [topology[0], ...sources['owl-1']]);
    const quota = await page.evaluate(() => window.__voxkeraModelBatch.checkRuntimeQuotas());
    assert.equal(quota.status.peakReservedBytes, quota.limits.maxPreparedBytes);
    assert.equal(quota.status.workersStarted, 1);
    assert.equal(quota.status.rejectedByQuota, 3);
    assert.ok(quota.spawned > 0 && quota.spawned < 64);
    assert.equal(quota.status.reservedBytes + quota.status.preparedBytes + quota.status.sourceBytes + quota.status.spawning, 0);
    assert.ok(quota.status.publication.overBudgetFrames > 0);
    record({ operation: 'quota', quota });
  });
}

function describe(samples) {
  const sorted = samples.filter(Number.isFinite).toSorted((a, b) => a - b);
  const rank = q => sorted[Math.ceil(sorted.length * q) - 1];
  return sorted.length ? { n: sorted.length, p50: rank(.5), p95: rank(.95), p99: rank(.99), max: sorted.at(-1) } : { n: 0 };
}

function summarize(rows) {
  return Object.fromEntries(suites.map(suite => [suite, Object.fromEntries(modes.map(mode => {
    const group = rows.filter(row => row.mode === mode && row.suite === suite);
    assert.equal(group.length, blocks * repeats);
    const active = group.filter(row => row.inputDuringWork);
    return [mode, { samples: group.length, inputDuringWork: active.length, inputWhileWork: describe(active.map(row => row.timings.input)),
      handlerWhileWork: describe(active.map(row => row.timings.handlerWait)),
      ...Object.fromEntries(Object.keys(group[0].timings).map(key => [key, describe(group.map(row => row.timings[key]))])) }];
  }))]));
}

function paired(rows) {
  return Object.fromEntries(suites.map(suite => [suite, Object.fromEntries(modes.slice(1).map(mode => [mode,
    Object.fromEntries(['input', 'ready', 'maxFrame'].map(metric => {
      const rank = metric === 'ready' ? 'p50' : 'p95';
      const value = (block, method) => describe(rows.filter(row => row.block === block && row.suite === suite && row.mode === method)
        .map(row => row.timings[metric]))[rank];
      const deltas = Array.from({ length: blocks }, (_, i) => value(i + 1, mode) - value(i + 1, 'v07'));
      return [metric, { rank, deltas, faster: deltas.filter(delta => delta < 0).length, medianDelta: describe(deltas).p50 }];
    }))]))]));
}

const fileManifest = tree => Object.fromEntries(['character', 'asset-game'].map(example => {
  const dist = path.join(tree, 'examples', example, 'dist');
  return [example, Object.fromEntries(walk(dist).map(file => [path.relative(dist, file).split(path.sep).join('/'), sha(readFileSync(file))]))];
}));
const sourcePaths = ['packages', 'examples', 'scripts', 'package.json', 'package-lock.json'];
const inputs = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...sourcePaths],
  { cwd: root, encoding: 'utf8' }).split('\0').filter(file => file && existsSync(path.join(root, file))).sort();
const manifest = { baseline: target, experimentHead: git(root, 'rev-parse', 'HEAD'),
  sourceHash: sha(inputs.map(file => `${file}\0${sha(readFileSync(path.join(root, file)))}\n`).join('')),
  locks: [baseline, root].map(tree => sha(readFileSync(path.join(tree, 'package-lock.json')))),
  baselineBuild: fileManifest(baseline), experimentBuild: fileManifest(root),
  terrainBuild: Object.fromEntries(walk(path.join(root, 'examples', 'terrain', 'dist'))
    .map(file => [path.relative(path.join(root, 'examples', 'terrain', 'dist'), file).split(path.sep).join('/'), sha(readFileSync(file))])),
  fixtureHashes: Object.fromEntries(Object.entries(sources).map(([suite, texts]) => [suite, texts.map(sha)])),
  relayFixtures: [owl, ...owlMisses].map(sha), blocks, repeats, nominalHz: 60, targetInputMs: 33, expandedComparison };
const lock = tree => JSON.parse(readFileSync(path.join(tree, 'package-lock.json'))).packages;
for (const dependency of ['@babylonjs/core', 'vite', 'playwright', 'typescript', 'zod']) {
  assert.equal(lock(root)[`node_modules/${dependency}`]?.version, lock(baseline)[`node_modules/${dependency}`]?.version);
}

let browser;
try {
  const terrain = await serve(root, 'terrain');
  for (const [label, tree] of [['v07', baseline], ['current', root]]) {
    urls[label] = { character: await serve(tree, 'character', terrain), 'asset-game': await serve(tree, 'asset-game') };
  }
  if (values.memory) {
    const memoryRows = [];
    for (let block = 0; block < 5; block++) {
      const order = [...modes.slice(block % modes.length), ...modes.slice(0, block % modes.length)];
      for (const mode of order) {
        browser = await chromium.launch({ channel, headless: true, args: ['--force_low_power_gpu'] });
        try {
          memoryRows.push(await inPage(browser, async page => {
            await modelPage(page, mode);
            await setSources(page, 'topology-16');
            const memory = await createBrowserMemoryProbe(browser, page);
            try {
              const before = await memory.snapshot();
              const row = await models(page, mode, 'topology-16', false);
              record({ ...row, block: block + 1, mode, memory: true });
              const after = await memory.snapshot();
              return { mode, block: block + 1, before, after };
            } finally { await memory.close(); }
          }));
        } finally { await browser.close(); browser = undefined; }
      }
      console.log(`Runtime model memory block ${block + 1}/5 passed`);
    }
    write('memory.json', { ...manifest, rendererRuns: memoryRows });
  } else if (values.profiles) {
    const profiles = [];
    for (const mode of modes) for (const suite of ['topology-16', 'shared-16', ...(asyncModes.includes(mode) ? ['mixed-16'] : [])]) {
      browser = await chromium.launch({ channel, headless: true, args: ['--force_low_power_gpu'] });
      try {
        profiles.push(await inPage(browser, async page => {
          await modelPage(page, mode);
          await setSources(page, suite);
          if (suite === 'mixed-16') await mountTerrain(page);
          const memory = await createBrowserMemoryProbe(browser, page);
          try {
            const before = await memory.snapshot();
            await models(page, mode, suite, false);
            const observations = suite === 'shared-16' ? 4 : 1;
            await collectRuntimeProfile(page, output, `${mode}-${suite}`, async () => {
              for (let i = 0; i < observations; i++) {
                const row = await models(page, mode, suite, false);
                record({ ...row, mode, diagnostic: true });
              }
            });
            const after = await memory.snapshot();
            return { mode, suite, observations, before, after };
          } finally { await memory.close(); }
        }));
      } finally { await browser.close(); browser = undefined; }
      console.log(`Runtime model profile ${mode} ${suite}`);
    }
    write('profiles.json', { ...manifest, profiles });
  } else {
    browser = await chromium.launch({ channel, headless: true, args: ['--force_low_power_gpu'] });
    const cdp = await browser.newBrowserCDPSession();
    const { gpu } = await cdp.send('SystemInfo.getInfo');
    await cdp.detach();
    const environment = { browser: browser.version(), channel, cpu: os.cpus()[0].model.trim(), node: process.version,
      os: os.version(), viewport, renderer: gpu.auxAttributes?.glRenderer };
    if (values.smoke) await controls(browser);
    const rows = [], coldOwl = [];
    for (let block = 0; block < blocks; block++) {
      const rotation = block % modes.length;
      const shifted = [...modes.slice(rotation), ...modes.slice(0, rotation)];
      const order = block < modes.length ? shifted : shifted.toReversed();
      for (const mode of order) {
        const push = row => { const result = { block: block + 1, mode, ...row }; rows.push(result); record(result); };
        await inPage(browser, async page => {
          await modelPage(page, mode);
          for (const suite of suites.filter(item => sources[item])) {
            await setSources(page, suite);
            const warmup = await models(page, mode, suite, block === 0);
            if (block === 0) record({ ...warmup, mode, operation: 'correctness' });
            if (suite === 'owl-1') {
              coldOwl.push({ mode, ...warmup.timings });
              if (block > 0) record({ ...warmup, block: block + 1, mode, operation: 'cold-owl' });
            }
            for (let repeat = 0; repeat < repeats; repeat++) {
              const offset = suite === 'classic-16' || suite === 'topology-16' ? [0, 24, 64, 128][repeat] : 0;
              push(await models(page, mode, suite, false, offset));
            }
          }
        });
        await inPage(browser, async page => {
          await modelPage(page, mode);
          await mountTerrain(page);
          await setSources(page, 'mixed-16');
          await models(page, mode, 'mixed-16', false);
          for (let repeat = 0; repeat < repeats; repeat++) {
            push(await models(page, mode, 'mixed-16', false, [0, 24, 64, 128][repeat]));
          }
        });
        await inPage(browser, async page => {
          await relayPage(page, mode);
          for (let repeat = 0; repeat < repeats; repeat++) push(await relay(page, 'relay-hit', owl));
          await relay(page, 'relay-miss', owlMisses.at(-1));
          for (let repeat = 0; repeat < repeats; repeat++) push(await relay(page, 'relay-miss', owlMisses[repeat]));
          await page.evaluate(() => window.__relay.dispose());
        });
      }
      console.log(`Runtime model block ${block + 1}/${blocks} passed`);
    }
    const stages = [];
    for (const mode of asyncModes) await inPage(browser, async page => {
      await modelPage(page, mode);
      for (const [suite, phase] of [['topology-16', 'preparing'], ['topology-16', 'publishing'], ['shared-16', 'spawning']]) {
        await setSources(page, suite);
        const samples = [];
        for (let i = 0; i < (values.smoke ? 1 : 8); i++) {
          const row = await models(page, mode, suite, false, 0, phase);
          samples.push(row);
          record({ ...row, mode, operation: 'input-phase' });
        }
        stages.push({ mode, suite, phase, input: describe(samples.map(row => row.timings.input)),
          handlerWait: describe(samples.map(row => row.timings.handlerWait)) });
      }
    });
    write('summary.json', { ...manifest, environment, measured: rows.length, suites: summarize(rows), paired: paired(rows),
      stages,
      coldOwl: Object.fromEntries(modes.map(mode => {
        const group = coldOwl.filter(row => row.mode === mode);
        return [mode, { input: describe(group.map(row => row.input)), ready: describe(group.map(row => row.ready)) }];
      })) });
  }
  console.log(`Runtime model evidence: ${output}`);
} catch (error) {
  console.error(`Partial runtime model evidence: ${output}`);
  throw error;
} finally {
  await browser?.close();
  await Promise.all(servers.map(app => new Promise(resolve => app.httpServer.close(resolve))));
}
