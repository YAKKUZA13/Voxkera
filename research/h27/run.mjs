import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium, firefox, webkit } from 'playwright';
import { build, preview } from 'vite';
import { modelFixtures } from '../../scripts/benchmark-models.mjs';
import { installGpuCounters } from '../../scripts/instance-gl-counters.mjs';
import { root, walk } from '../../scripts/lib.mjs';
import { deliveryRoute, replayRelay } from './relay.mjs';
import { replayZones, serveZones, zoneFixture } from './zones.mjs';
import { allocationProfile, assertOverload, diagnosticsPair, endurance, pairSummary, regressionControls } from './mixed.mjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, blocks: { type: 'string' }, channel: { type: 'string' },
  angle: { type: 'string' }, output: { type: 'string' }, scenarios: { type: 'string' },
  campaign: { type: 'string' }, 'endurance-seconds': { type: 'string' }, browser: { type: 'string' },
} });
const blocks = Number(values.blocks ?? (values.smoke ? 1 : 7));
assert.ok(Number.isSafeInteger(blocks) && blocks >= 1, 'Expected a positive block count');
const campaign = values.campaign ?? 'baseline';
assert.ok(['baseline', 'paired', 'controls', 'endurance', 'allocation'].includes(campaign));
const enduranceSeconds = Number(values['endurance-seconds'] ?? (values.smoke ? 8 : 900));
assert.ok(Number.isSafeInteger(enduranceSeconds) && enduranceSeconds > 0);
const seed = 417;
const viewport = { width: 1280, height: 800 };
const browserName = values.browser ?? 'chromium';
const browsers = { chromium, firefox, webkit };
assert.ok(Object.hasOwn(browsers, browserName));
const isChromium = browserName === 'chromium';
assert.ok(isChromium || (!values.channel && !values.angle && campaign === 'baseline'),
  'CDP-enabled campaigns and channel/ANGLE overrides require Chromium');
const channel = values.channel ?? (isChromium && process.platform === 'win32' ? 'msedge' : undefined);
const angle = values.angle ?? (isChromium && process.platform === 'win32' ? 'd3d11' : undefined);
assert.ok([undefined, 'd3d11', 'gl', 'swiftshader'].includes(angle), 'Unsupported ANGLE configuration');
const args = angle ? [`--use-angle=${angle}`] : [];
if (angle === 'swiftshader') args.push('--enable-unsafe-swiftshader');
const sha = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const digestFile = pathname => sha(readFileSync(new URL(pathname, import.meta.url)));
const character = path.join(root, 'examples/character');
const terrain = path.join(root, 'examples/terrain');
const relay = path.join(root, 'examples/asset-game');
const zone = path.join(root, 'research/h27/zone');
const wantsZones = campaign === 'baseline' && (!values.scenarios || values.scenarios.split(',').includes('W4'));
const apps = { character, terrain, relay };
if (wantsZones) {
  await build({ root: zone, configFile: false, logLevel: 'error' });
  apps.zone = zone;
}
const builds = Object.fromEntries(Object.entries(apps).map(([name, app]) => {
  const dist = path.join(app, 'dist');
  return [name, Object.fromEntries(walk(dist).map(file => [
    path.relative(dist, file).split(path.sep).join('/'), sha(readFileSync(file)),
  ]))];
}));
const fixtures = modelFixtures(readFileSync(path.join(character, 'dist/characters/black-gold-knight.json')), 64);
const relaySourceHash = builds.relay['assets/studio-owl.json'];
assert.match(relaySourceHash, /^[a-f0-9]{64}$/, 'Copper Relay asset needs a fresh build');
const relaySource = readFileSync(path.join(relay, 'dist/assets/studio-owl.json'), 'utf8');
const zoneWork = zoneFixture(relaySource);
const scenarioCases = [
  { id: 'W0', fixture: 'idle' },
  ...[1, 16, 64].flatMap(count => ['unique', 'shared'].map(mode => ({
    id: 'W1', fixture: `knight-${mode}-${count}`, count, mode,
  }))),
  { id: 'W2', fixture: 'terrain-generate-and-edit' },
  ...(values.smoke ? [1000] : [1000, 5000]).map(count => ({ id: 'W3', fixture: `dense-owl-${count}`, count })),
  { id: 'W4', fixture: 'active-zone-revisits-and-interrupted-transition' },
  { id: 'W5', fixture: 'knight-unique-16-plus-terrain', count: 16, mode: 'unique', mixed: true },
  { id: 'W6', fixture: 'scene-dispose-during-burst', cancel: true },
  { id: 'W7', fixture: 'copper-relay-three-deliveries' },
];
const selected = values.scenarios?.split(',') ?? [...new Set(scenarioCases.map(item => item.id))];
for (const id of selected) assert.ok(scenarioCases.some(item => item.id === id), `Unknown scenario ${id}`);
const cases = scenarioCases.filter(item => selected.includes(item.id));
const baseOutput = path.resolve(root, values.output ?? 'artifacts/research/h27');
mkdirSync(baseOutput, { recursive: true });
const output = mkdtempSync(path.join(baseOutput, values.smoke ? 'smoke-' : 'pilot-'));
const write = (file, value) => writeFileSync(path.join(output, file), JSON.stringify(value, null, 2) + '\n');
const rawPath = path.join(output, 'trials.ndjson');
const rows = [];
const record = row => {
  rows.push(row);
  appendFileSync(rawPath, JSON.stringify(row) + '\n');
};
const revision = git('rev-parse', 'HEAD');
const environmentId = `local-${browserName}`;
const terrainTrace = { backend: 'transfer-packed', workers: 2, shape: 'mixed', side: 32, chunks: 8,
  edit: { points: [[31, 31, 8]], material: 2 }, pickRay: { origin: [31, 33, 8], direction: [0, -1, 0] } };
write('config.json', {
  schemaVersion: 1, study: 'H27', revision, dirty: git('status', '--short', '--untracked-files=all'),
  lockfileSha256: sha(readFileSync(path.join(root, 'package-lock.json'))),
  driverHashes: Object.fromEntries(['./run.mjs', './relay.mjs', '../../scripts/instance-gl-counters.mjs',
    '../../scripts/benchmark-models.mjs', './mixed.mjs', './zones.mjs', './zone/index.html', './zone/world.ts']
    .map(file => [file, digestFile(file)])),
  builds,
  seed, viewport, dpr: 1, blocks, cases, nominalFrameMs: 1000 / 60, campaign, enduranceSeconds,
  model: { mode: 'worker-2', sourceHashes: fixtures.variants.map(item => item.hash) },
  relay: { deliveryRoute, hub: [0, -5], sourceHash: relaySourceHash },
  zones: { manifest: zoneWork.manifest, route: zoneWork.route, delayMs: zoneWork.delayMs },
  terrain: terrainTrace,
});

const stats = values => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const rank = q => sorted[Math.ceil(sorted.length * q) - 1] ?? null;
  return { n: sorted.length, p50: rank(.5), p95: rank(.95), p99: rank(.99), max: sorted.at(-1) ?? null };
};
const frameStats = intervals => ({
  ...stats(intervals),
  overBudget: intervals.filter(interval => interval > 1000 / 60).length,
});
const summarizeFrames = (trials, metric = 'frameIntervalMs') => {
  const frames = trials.map(row => row.metrics[metric]).filter(Boolean);
  if (!frames.length) return null;
  const observations = frames.reduce((sum, frame) => sum + frame.n, 0);
  return {
    blocks: frames.length, observations,
    blockP50Ms: stats(frames.map(frame => frame.p50)),
    blockP95Ms: stats(frames.map(frame => frame.p95)),
    blockP99Ms: stats(frames.map(frame => frame.p99)),
    overBudget: frames.reduce((sum, frame) => sum + frame.overBudget, 0),
  };
};
const sourceTexts = fixtures.variants.map(item => item.text);
const fixtureProofs = new Map();
const terrainProofs = new Set();
const hitPoint = { x: 31, y: 31, z: 8, material: 2 };
const terrainURL = '/terrain/?terrain-benchmark=1&terrain-lod-test=1&mesh-backend=transfer-packed&mesh-workers=2';

function installTerrainReplay({ shape, side, chunks, edit, pickRay }) {
  window.__h27PlayTerrain = async (terrain, seed) => {
    const gen = await terrain.reset(shape, side, seed, chunks);
    const change = await terrain.edit([edit]);
    const pick = await terrain.queryTerrain(pickRay);
    return { timeOrigin: terrain.timeOrigin, gen, change, pick };
  };
}

function checkTerrain(ground) {
  assert.equal(ground.gen.mesher.backend, 'transfer-packed');
  assert.equal(ground.gen.chunks.length, 8);
  assert.ok(ground.change.edits.length && ground.change.chunks.length);
  assert.deepEqual(Object.fromEntries(Object.keys(hitPoint).map(key => [key, ground.pick?.[key]])), hitPoint);
  const terrainProof = JSON.stringify([ground.audit.contentHash, ground.audit.meshHashes]);
  if (terrainProofs.size) assert.ok(terrainProofs.has(terrainProof), 'Terrain replay fingerprints changed');
  terrainProofs.add(terrainProof);
  return { terrainReadyMs: ground.gen.rendered.end - ground.gen.startedAt,
    terrainEditReadyMs: ground.change.rendered.end - ground.change.startedAt };
}

async function replay(browser, origin, item, block) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const inputDelayMs = [0, 24, 64, 128][(block - 1) % 4];
    if (item.id === 'W3') {
      await page.addInitScript(installGpuCounters);
      await page.exposeBinding('__instanceInput', ({ page }) => page.keyboard.press('KeyD'));
      await page.goto(`${origin}/?instance-benchmark=1`);
      await page.waitForFunction(() => window.__voxkeraInstances);
      const dense = await page.evaluate(async ({ source, count, frames }) => {
        const api = window.__voxkeraInstances;
        const drawn = await api.run(source, count, 'instance', true, frames, false, { updates: 'full', workload: 'pan' });
        return { drawn, after: api.clear() };
      }, { source: relaySource, count: item.count, frames: values.smoke ? 12 : 42 });
      assert.deepEqual(pageErrors, []);
      assert.equal(dense.drawn.count, item.count);
      assert.equal(dense.drawn.stats.visualObjects, dense.drawn.stats.geometries * item.count);
      assert.deepEqual(dense.after, dense.drawn.baseline);
      assert.ok(dense.drawn.samples.every(frame => frame.drawCalls > 0));
      assert.equal(dense.drawn.inputs.length, 3);
      assert.ok(dense.drawn.inputs.every(input => input.hit && input.at <= input.handledAt && input.handledAt <= input.renderedAt));
      return { dense, metrics: { layoutToFirstDrawMs: dense.drawn.firstDrawMs,
        frameIntervalMs: frameStats(dense.drawn.samples.slice(1).map(frame => frame.intervalMs)),
        inputToFrameMs: dense.drawn.inputs.map(input => input.renderedAt - input.at),
        drawCalls: stats(dense.drawn.samples.map(frame => frame.drawCalls)),
        logicalGlBufferBytes: dense.drawn.live.glBytes } };
    }
    await page.exposeBinding('__voxkeraDriveInput', async ({ page }) => {
      if (inputDelayMs) await delay(inputDelayMs);
      await page.keyboard.press('KeyD');
    });
    await page.addInitScript(installTerrainReplay, terrainTrace);
    if (item.id === 'W2') {
      await page.exposeBinding('__voxkeraTerrainDriveInput', ({ page }) => page.keyboard.press('KeyD'));
      await page.goto(`${origin}${terrainURL}&terrain-diagnostics=1`);
      await page.waitForFunction(() => window.__voxkeraTerrain);
      const ground = await page.evaluate(async seed => {
        const terrain = window.__voxkeraTerrain;
        const output = await window.__h27PlayTerrain(terrain, seed);
        return { ...output, audit: await terrain.inspect() };
      }, seed);
      assert.deepEqual(pageErrors, []);
      const input = ground.change.input;
      assert.ok(input?.at <= input?.handledAt && input?.handledAt <= input?.renderedAt);
      return { ground, metrics: { ...checkTerrain(ground), inputToHandlerMs: input.handledAt - input.at,
        inputToFrameMs: input.renderedAt - input.at } };
    }
    await page.goto(`${origin}/?model-benchmark=batch&runtime-model-pipeline=worker-2`);
    await page.waitForFunction(() => window.__voxkeraModelBatch);
    const pageEnvironment = await page.evaluate(() => ({
      timeOrigin: performance.timeOrigin, crossOriginIsolated, dpr: devicePixelRatio,
      visibility: document.visibilityState,
    }));
    const sampleFrames = count => page.evaluate(count => new Promise(resolve => {
      const stamps = [];
      function frame(at) {
        stamps.push(at);
        if (stamps.length > count) resolve(stamps.slice(1).map((value, i) => value - stamps[i]));
        else requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    }), count);
    const frames = await sampleFrames(item.id === 'W0' && !values.smoke ? 120 : 8);
    assert.deepEqual(pageErrors, []);
    if (item.id === 'W0') {
      const before = await page.evaluate(() => window.__voxkeraModelBatch.cameraPose());
      const cameraFrames = sampleFrames(32);
      await page.mouse.move(420, 400);
      await page.mouse.down();
      try { await page.mouse.move(660, 350, { steps: 12 }); }
      finally { await page.mouse.up(); }
      await page.waitForFunction(before => {
        const now = window.__voxkeraModelBatch.cameraPose();
        return Math.abs(now.alpha - before.alpha) + Math.abs(now.beta - before.beta) > .05;
      }, before);
      const camera = await cameraFrames;
      assert.deepEqual(pageErrors, []);
      return { metrics: { frameIntervalMs: frameStats(frames), cameraFrameIntervalMs: frameStats(camera) },
        frames, camera, before, after: await page.evaluate(() => window.__voxkeraModelBatch.cameraPose()), pageEnvironment };
    }

    await page.evaluate(texts => window.__voxkeraModelBatch.setSources(texts), sourceTexts);
    if (item.cancel) {
      const quota = await assertOverload(page, relaySource);
      const cancelled = await page.evaluate(() => window.__voxkeraModelBatch.cancelRuntime(false));
      assert.ok(cancelled.active.active > 0 && cancelled.settled.every(state => state === 'rejected'));
      assert.deepEqual(cancelled.after, cancelled.before);
      const recovery = await page.evaluate(() => window.__voxkeraModelBatch.run(1, 'shared', true));
      assert.deepEqual(recovery.afterDisposal, recovery.baseline);
      const disposed = await page.evaluate(() => window.__voxkeraModelBatch.cancelRuntime(true));
      assert.ok(disposed.disposed && disposed.settled.every(state => state === 'rejected'));
      assert.ok(Object.values(disposed.after).every(value => value === 0));
      assert.equal(disposed.state.workersStarted, disposed.state.workersStopped);
      for (const { state } of [cancelled, disposed]) {
        assert.equal(state.preparedBytes + state.active + state.waiting + state.reservedBytes, 0);
      }
      assert.deepEqual(pageErrors, []);
      return { metrics: { rejectedByQuota: quota.status.rejectedByQuota,
        rejectedAfterCancel: cancelled.settled.length, rejectedAfterDispose: disposed.settled.length },
        quota, cancelled, recovery, disposed, pageEnvironment };
    }

    if (item.mixed) {
      await page.evaluate(url => {
        const frame = document.createElement('iframe');
        frame.id = 'h27-terrain';
        frame.src = url;
        frame.style.cssText = 'position:fixed;bottom:0;right:0;width:320px;height:240px;pointer-events:none;border:0';
        document.body.append(frame);
      }, terrainURL);
      await page.waitForFunction(() => document.getElementById('h27-terrain').contentWindow.__voxkeraTerrain);
    }
    const outcome = await page.evaluate(async ({ count, mode, mixed, seed }) => {
      const api = window.__voxkeraModelBatch;
      const terrain = mixed && document.getElementById('h27-terrain').contentWindow.__voxkeraTerrain;
      const [model, ground] = await Promise.all([api.run(count, mode, true), terrain && window.__h27PlayTerrain(terrain, seed)]);
      // Run the terrain surface audit after timing both workloads.
      if (terrain) ground.audit = await terrain.inspect();
      return { model, ground };
    }, { count: item.count, mode: item.mode, mixed: Boolean(item.mixed), seed });
    const { model, ground } = outcome;
    assert.deepEqual(pageErrors, []);
    assert.equal(model.count, item.count);
    const expected = fixtures.variants.slice(0, item.mode === 'shared' ? 1 : item.count).map(({ hash }) => hash);
    assert.deepEqual(model.jobs.map(({ hash }) => hash), expected);
    assert.deepEqual(model.liveInstances, item.mode === 'shared' ? [item.count] : Array(item.count).fill(1));
    assert.equal(model.remainingInstances, 0);
    assert.deepEqual(model.afterDisposal, model.baseline);
    assert.ok(model.models.every(mesh => mesh.activeMeshes === mesh.geometries && mesh.geometries > 0));
    const proof = { fingerprints: model.fingerprints, geometry: model.output };
    const key = `${item.mode}/${item.count}`;
    if (fixtureProofs.has(key)) assert.deepEqual(proof, fixtureProofs.get(key));
    else fixtureProofs.set(key, proof);
    const input = model.load.input;
    assert.ok(input?.at <= input?.handledAt && input?.handledAt <= input?.renderedAt, 'Trusted input did not reach a frame');
    const workloadIntervals = model.load.frames.filter(frame => Number.isFinite(frame.intervalMs) &&
      frame.start - frame.intervalMs >= model.startedAt && frame.start <= model.readyRenderAt);
    const metrics = {
      inputToHandlerMs: input.handledAt - input.at, inputToFrameMs: input.renderedAt - input.at,
      inputDuringWork: input.at >= model.startedAt && input.at <= model.readyRenderAt,
      readyMs: model.readyRenderAt - model.startedAt, cleanupMs: model.disposedAt - model.disposeStartedAt,
      frameIntervalMs: frameStats(workloadIntervals.map(frame => frame.intervalMs)),
      modelPreparedPeakBytes: model.runtime.peakPreparedBytes,
      modelOutputGeometryBytes: model.output.geometryBytes,
    };
    if (ground) {
      Object.assign(metrics, checkTerrain(ground));
      const delta = ground.timeOrigin - pageEnvironment.timeOrigin;
      const terrainStart = ground.gen.startedAt + delta;
      const terrainEnd = ground.change.rendered.end + delta;
      metrics.overlapMs = Math.min(terrainEnd, model.readyRenderAt) - Math.max(terrainStart, model.startedAt);
      assert.ok(metrics.overlapMs > 0, 'Model and terrain workloads did not overlap');
      metrics.overlappingWorkerPairs = model.jobs.reduce((count, { timing }) =>
        count + [...ground.gen.chunks, ...ground.change.chunks].filter(chunk =>
          chunk.dispatchAt + ground.timeOrigin < timing.preparedAt &&
          chunk.receivedAt + ground.timeOrigin > timing.dispatchedAt).length, 0);
      assert.ok(metrics.overlappingWorkerPairs > 0, 'Model and terrain worker lifetimes did not overlap');
      metrics.inputDuringBoth = metrics.inputDuringWork && input.at >= terrainStart && input.at <= terrainEnd;
      metrics.fullReadyMs = Math.max(terrainEnd, model.readyRenderAt) - Math.min(terrainStart, model.startedAt);
    }
    let warm;
    if (item.id === 'W1') {
      warm = await page.evaluate(({ count, mode }) => window.__voxkeraModelBatch.run(count, mode, true), item);
      assert.deepEqual(warm.fingerprints, model.fingerprints);
      assert.deepEqual(warm.output, model.output);
      assert.deepEqual(warm.afterDisposal, warm.baseline);
      assert.equal(warm.remainingInstances, 0);
      assert.ok(warm.load.input?.at <= warm.load.input?.renderedAt);
      metrics.warmReadyMs = warm.readyRenderAt - warm.startedAt;
      metrics.warmInputToFrameMs = warm.load.input.renderedAt - warm.load.input.at;
    }
    return { metrics, inputDelayMs, pageEnvironment, ...outcome, warm };
  } finally { await context.close(); }
}

const serve = (root, options) => preview({ root, configFile: false, logLevel: 'silent', ...options,
  preview: { host: '127.0.0.1', port: 0, strictPort: true, ...options?.preview },
});
const originOf = server => `http://127.0.0.1:${server.httpServer.address().port}`;
let browser, terrainServer, characterServer, relayServer, zoneServer;
let campaignSummary = null;
try {
  terrainServer = await serve(terrain, { base: '/terrain/' });
  characterServer = await serve(character, { preview: { proxy: { '/terrain': originOf(terrainServer) } } });
  relayServer = await serve(relay);
  if (wantsZones) zoneServer = await serveZones(zone, zoneWork);
  browser = await browsers[browserName].launch({ channel, headless: true, args,
    ...(browserName === 'firefox' && { firefoxUserPrefs: { 'webgl.force-enabled': true } }) });
  let renderer = null, devices = null;
  if (isChromium) {
    const cdp = await browser.newBrowserCDPSession();
    const { gpu } = await cdp.send('SystemInfo.getInfo');
    await cdp.detach();
    renderer = gpu.auxAttributes?.glRenderer ?? null;
    devices = gpu.devices;
  }
  let powerPlan = null;
  if (process.platform === 'win32') {
    try { powerPlan = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).trim(); }
    catch { /* Environment capture is optional on restricted Windows installations. */ }
  }
  write('environment.json', { environmentId, browser: browser.version(), channel: channel ?? 'playwright',
    node: process.version, os: os.version(), cpu: os.cpus()[0].model, logicalThreads: os.availableParallelism(),
    totalMemory: os.totalmem(), args, renderer, gpu: devices, headless: true, powerPlan,
    softwareRenderer: renderer === null ? null : /swiftshader|llvmpipe|basic render/i.test(renderer) });
  if (campaign !== 'baseline') {
    const config = { viewport, sources: sourceTexts.slice(0, 16), sourceHashes: fixtures.variants.map(item => item.hash), smallSource: relaySource,
      origin: originOf(characterServer), seed, installTerrainReplay, terrainTrace, terrainURL, smoke: values.smoke,
      stats, frameStats };
    const capture = value => record({ study: 'H27', revision, environmentId, campaign, seed, ...value });
    try {
      if (campaign === 'paired') {
        const pairs = [];
        for (let block = 1; block <= blocks; block++) {
          const pair = await diagnosticsPair(browser, config, block);
          pairs.push(pair);
          capture({ outcome: 'completed', operation: 'diagnostics-pair', block, pair });
        }
        campaignSummary = { blocks, effects: pairSummary(pairs, config) };
      }
      if (campaign === 'controls') {
        const controls = await regressionControls(browser, config);
        for (const control of controls) capture({ outcome: control.detected ? 'completed' : 'failed', ...control });
        campaignSummary = controls.map(({ fault, detected }) => ({ fault, detected }));
      }
      if (campaign === 'endurance') {
        campaignSummary = await endurance(browser, config, enduranceSeconds, capture);
        capture({ outcome: 'completed', operation: 'teardown', result: campaignSummary });
      }
      if (campaign === 'allocation') {
        const profile = await allocationProfile(browser, config);
        write('allocation-profile.json', profile);
        const { scope, before, during, afterGC } = profile;
        campaignSummary = { scope, before, during, afterGC };
        capture({ outcome: 'completed', operation: 'separate-allocation-profile' });
      }
    } catch (error) {
      capture({ outcome: 'failed', error: error.stack });
      console.error(error);
    }
  }
  trials: for (let block = 1; campaign === 'baseline' && block <= blocks; block++) {
    const order = cases.map((_, i) => cases[(i + block - 1) % cases.length]);
    for (const item of order) {
      const identity = { study: 'H27', revision, environmentId, scenario: item.id, fixture: item.fixture,
        seed, block, trial: 1, variant: 'current-engine', phase: 'initial-page' };
      const controller = new AbortController();
      try {
        const activeReplay = item.id === 'W7'
          ? replayRelay(browser, originOf(relayServer), { viewport, sourceHash: relaySourceHash, frameStats })
          : item.id === 'W4' ? replayZones(browser, originOf(zoneServer), { viewport, fixture: zoneWork })
            : replay(browser, originOf(characterServer), item, block);
        const replayResult = await Promise.race([
          activeReplay,
          delay(120_000, null, { signal: controller.signal }).then(() => { throw new Error('Trial timeout'); }),
        ]);
        record({ ...identity, outcome: 'completed', ...replayResult, correctness: { passed: true } });
      } catch (error) {
        const timedOut = error.message === 'Trial timeout';
        record({ ...identity, outcome: timedOut ? 'timeout' : 'failed',
          metrics: {}, error: error.stack, correctness: { passed: false } });
        console.error(`${item.fixture}, block ${block}: ${error.message}`);
        if (timedOut) break trials;
      } finally { controller.abort(); }
    }
  }
} finally {
  await browser?.close();
  await zoneServer?.close();
  await relayServer?.close();
  await characterServer?.close();
  await terrainServer?.close();
}

write('summary.json', campaign === 'baseline' ? {
  revision, blocks, status: 'exploratory', results: cases.map(item => {
    const trials = rows.filter(row => row.fixture === item.fixture);
    const metrics = Object.keys(trials.find(row => row.outcome === 'completed')?.metrics ?? {});
    return { ...item, outcomes: trials.map(row => row.outcome), frames: summarizeFrames(trials),
      ...(item.id === 'W0' && { cameraFrames: summarizeFrames(trials, 'cameraFrameIntervalMs') }),
      metrics: Object.fromEntries(metrics.flatMap(key => {
        const values = trials.map(row => row.metrics[key]);
        if (values.some(Number.isFinite)) return [[key, stats(values)]];
        if (values.some(value => typeof value === 'boolean')) {
          return [[key, { yes: values.filter(value => value === true).length,
            no: values.filter(value => value === false).length }]];
        }
        if (values.some(Array.isArray)) return [[key, { blocks: values.filter(Array.isArray).map(stats) }]];
        return [];
      })) };
  }),
  missingMetrics: {
    processMemory: 'Requires a separate browser-process sampling pass.',
    allocationBytes: 'Requires a separate allocation profile.',
    displayedFrame: 'Browser frame timestamp and semantic readiness, without display-present measurement.',
  },
} : { revision, campaign, result: campaignSummary, outcomes: rows.map(row => row.outcome) });
console.log(output);
if (rows.some(row => row.outcome !== 'completed')) process.exitCode = 1;
