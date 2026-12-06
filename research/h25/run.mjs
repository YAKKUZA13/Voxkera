import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, firefox } from 'playwright';
import { build, preview } from 'vite';
import { applyFrame, buildWorld, calibrateAuthored } from './fixture.mjs';
import { createCpuCull, oracleRows, visibilityProof } from './visibility.mjs';
import { owlSource } from './h29/grouping.mjs';

const { values } = parseArgs({ options: {
  campaign: { type: 'string' }, scenarios: { type: 'string' }, variants: { type: 'string' },
  blocks: { type: 'string' }, channel: { type: 'string' }, browser: { type: 'string' }, angle: { type: 'string' },
  output: { type: 'string' }, proof: { type: 'string' }, 'build-only': { type: 'boolean' },
} });
const folder = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const protocol = JSON.parse(readFileSync(path.join(folder, 'protocol.json'), 'utf8'));
const campaign = values.campaign ?? 'main';
assert.ok(['smoke', 'audit', 'profile', 'main', 'lifecycle'].includes(campaign));
const selection = values.scenarios?.split(',') ?? (campaign === 'smoke' ? ['uniform-1k', 'h29-owl-1k']
  : campaign === 'profile' ? protocol.profiles : null);
const scenarios = protocol.scenarios.filter(scenario => !selection || selection.includes(scenario.id)).map(row => {
  const config = { ...protocol.defaults, ...row };
  config.aspect = config.width / config.height;
  if (config.layout === 'h29-authored') config.calibration = calibrateAuthored(config);
  if (campaign === 'smoke') {
    config.frames = 8;
    config.warmup = 3;
  }
  return config;
});
assert.ok(scenarios.length && (!selection || scenarios.length === selection.length));
const variants = values.variants?.split(',') ?? protocol.variants;
assert.ok(variants.every(variant => protocol.variants.includes(variant)));
const variantsFor = config => variants.filter(variant => !config.variants || config.variants.includes(variant));
const blocks = Number(values.blocks ?? (campaign === 'main' ? protocol.blocks : 1));
assert.ok(Number.isInteger(blocks) && blocks >= 1 && blocks <= 32);
const browserName = values.browser ?? 'chromium';
assert.ok(browserName === 'chromium' || browserName === 'firefox');
assert.ok(browserName === 'chromium' || campaign === 'lifecycle', 'Firefox is scoped to no-adapter fallback verification');
const channel = values.channel ?? (process.platform === 'win32' && browserName === 'chromium' ? 'msedge' : undefined);
const angle = values.angle ?? (process.platform === 'win32' && browserName === 'chromium' ? 'd3d11' : undefined);
const args = angle === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu']
  : angle ? ['--use-angle=' + angle] : [];
const digest = value => createHash('sha256').update(value).digest('hex');
const hash = file => digest(readFileSync(file));
const git = (...arguments_) => execFileSync('git', arguments_, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
assert.equal(revision, protocol.revision);
const location = path.resolve(root, values.output ?? 'artifacts/research/h25');
mkdirSync(location, { recursive: true });
const out = mkdtempSync(path.join(location, (values['build-only'] ? 'build' : campaign) + '-'));
const write = (file, value) => writeFileSync(path.join(out, file), JSON.stringify(value, null, 2) + '\n');
const dist = path.join(out, 'dist');
const owlPath = path.join(root, owlSource.source);
const owlText = readFileSync(owlPath, 'utf8');
assert.equal(hash(owlPath), owlSource.sha256, 'H27 Owl source changed');
const recursiveFiles = directory => readdirSync(directory, { withFileTypes: true, recursive: true })
  .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
const hashesAt = directory => Object.fromEntries(recursiveFiles(directory)
  .filter(file => !path.relative(directory, file).startsWith('results' + path.sep))
  .map(file => [path.relative(directory, file).split(path.sep).join('/'), hash(file)]));
const require = createRequire(import.meta.url);
const resolved = Object.fromEntries(['@voxkera/voxel-core', '@babylonjs/core/package.json', 'playwright/package.json']
  .map(name => {
    const file = require.resolve(name);
    return [name, { entry: file, sha256: hash(file) }];
  }));
const sourceHashes = hashesAt(folder);
const buildSourceHashes = Object.fromEntries(Object.entries(sourceHashes).filter(([filename]) =>
  /\.(mjs|wgsl|json|html)$/.test(filename) && !['run.mjs', 'selftest.mjs', 'verify.mjs'].includes(filename)));
const environment = { browserName, revision, dirtyWorkingTree: git('status', '--short'), node: process.version, os: os.version(),
  cpu: os.cpus()[0].model, logicalCpus: os.availableParallelism(), args, headless: true, channel: channel ?? 'playwright',
  playwright: require('playwright/package.json').version, babylon: require('@babylonjs/core/package.json').version,
  viewport: protocol.input.viewport, dpr: protocol.input.dpr, packageInputs: resolved,
  owlPath, owlSha256: hash(owlPath), lockSha256: hash(path.join(root, 'package-lock.json')), sourceHashes, buildSourceHashes };
if (process.platform === 'win32') {
  try {
    environment.powerScheme = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).trim()
      .match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\s+\([^)]+\)/i)?.[0] ?? null;
  } catch { environment.powerScheme = null; }
}

const proof = values.proof ? JSON.parse(readFileSync(path.resolve(values.proof), 'utf8')) : null;
if (campaign === 'main' && !values['build-only']) {
  assert.ok(proof, 'H25 main requires --proof from the accepted audit');
  assert.deepEqual(proof.buildSourceHashes, buildSourceHashes, 'Audit and benchmark inputs differ');
  for (const config of scenarios) {
    const covered = proof.cases.find(item => item.id === config.id);
    assert.ok(covered, 'Missing audit: ' + config.id);
    assert.equal(covered.layoutSha256, digest(JSON.stringify(config)), 'Camera and grouping configuration changed');
    assert.ok(variantsFor(config).every(variant => covered.controls.some(control =>
      control.variant === variant && control.outcome === 'completed')), 'Unpassed audit: ' + config.id);
  }
  assert.equal(proof.lifecycle.outcome, 'completed', 'Device lifecycle audit must pass');
}
const logConfig = { campaign, scenarios, variants, blocks, protocol, proofPath: values.proof ?? null };
write('config.json', logConfig);

await build({ root: folder, configFile: false, base: './', logLevel: 'error',
  build: { outDir: dist, emptyOutDir: false, rollupOptions: { input: path.join(folder, 'index.html') } },
});
environment.buildHashes = hashesAt(dist);
write('environment.json', environment);
if (values['build-only']) { console.log(out); process.exit(0); }
const server = await preview({
  root: folder, configFile: false, logLevel: 'silent', build: { outDir: dist },
  preview: { host: '127.0.0.1', port: 0, strictPort: true, headers: {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
});
const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/';
const rawPath = path.join(out, 'trials.ndjson');
const rows = [];
let browser, environmentId;

const wrapTimeout = async (promise, ms, reason) => {
  const controller = new AbortController();
  try {
    return await Promise.race([promise, delay(ms, undefined, { signal: controller.signal }).then(() => { throw new Error(reason); })]);
  } finally { controller.abort(); }
};

async function pageScope(action, beforeScript) {
  const context = await browser.newContext({ viewport: protocol.input.viewport, deviceScaleFactor: protocol.input.dpr });
  try {
    if (beforeScript) await context.addInitScript(beforeScript);
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => typeof window.auditH25 === 'function', null, { timeout: 15_000 });
    return await action(page, context);
  } finally { await context.close(); }
}

function lifecycleInput() {
  const workload = { ...protocol.defaults, id: 'frustum-lifecycle', count: 1000, geometryCount: 1, materialCount: 1,
    aspect: protocol.defaults.width / protocol.defaults.height, motion: 'teleport', visibility: .25 };
  return workload;
}

async function lifecycle() {
  const eligible = await pageScope(page => page.evaluate(workload => window.lifecycleH25(workload), lifecycleInput()));
  const fallbackWithoutGPU = await pageScope(page => page.evaluate(workload => window.lifecycleH25(workload), lifecycleInput()),
    () => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  return { ...eligible, fallbackWithoutGPU,
    outcome: eligible.outcome === 'completed' && fallbackWithoutGPU.outcome === 'completed' ? 'completed' : 'failed' };
}

const percentile = (values, proportion) => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  return sorted.length ? sorted[Math.ceil(sorted.length * proportion) - 1] : null;
};
function stats(values) {
  const list = values.filter(Number.isFinite);
  return list.length ? { n: list.length, min: Math.min(...list), p50: percentile(list, .50),
    p95: percentile(list, .95), p99: percentile(list, .99), max: Math.max(...list) } : null;
}

function realized(config) {
  const world = buildWorld(config);
  const culler = createCpuCull(world, world.chunks);
  const samples = [];
  for (let tick = 0; tick < config.frames; tick++) {
    const camera = applyFrame(world, config, tick);
    const { counts } = culler(camera.planes);
    const count = counts.reduce((sum, amount) => sum + amount, 0);
    samples.push({ tick, visible: count, fraction: count / world.ids.length,
      groups: counts.reduce((sum, amount) => sum + Number(amount !== 0), 0) });
  }
  return { nominal: config.visibility, fraction: stats(samples.map(sample => sample.fraction)),
    reference: 'typed exact-oracle-audited conservative sphere culler', samples };
}

async function audit() {
  const cases = [];
  for (const workload of scenarios) {
    const ticks = [...new Set([0, 1, 6, 7, Math.floor(workload.frames / 2), workload.frames - 1])];
    const args = { workload, owlText, variants: variantsFor(workload), ticks };
    const result = await pageScope(page => wrapTimeout(page.evaluate(options => window.auditH25(options), args), 120_000, 'H25 audit timed out'));
    cases.push({ ...result, realized: realized(workload), layoutSha256: digest(JSON.stringify(workload)) });
    console.log('H25 audited', workload.id, result.controls.map(row => row.variant + ':' + row.outcome));
    write('correctness.json', { cases, buildSourceHashes });
  }
  const life = await lifecycle();
  const status = cases.every(item => item.controls.every(control => control.outcome === 'completed')) && life.outcome === 'completed';
  write('correctness.json', { cases, lifecycle: life, status, buildSourceHashes });
  return status;
}

async function drive(cdp, epoch, scope) {
  const offered = [], replies = [];
  const count = Math.floor(scope.offerMs / protocol.input.intervalMs);
  for (let index = 1; index <= count; index++) {
    const planned = epoch + index * protocol.input.intervalMs;
    await delay(Math.max(0, planned - Date.now()));
    const right = index % 2 === 0;
    const timestamp = Date.now() / 1000;
    const params = { code: right ? 'KeyD' : 'KeyA', key: right ? 'd' : 'a', timestamp,
      windowsVirtualKeyCode: right ? 68 : 65 };
    offered.push({ code: params.code, plannedOffsetMs: planned - epoch, offeredEpochMs: timestamp * 1000 });
    replies.push(Promise.allSettled([
      cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params }),
      cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params }),
    ]));
  }
  const errors = (await Promise.all(replies)).flat().filter(item => item.status === 'rejected');
  if (errors.length) throw errors[0].reason;
  return offered;
}

function metrics(result, offered) {
  const all = result.samples;
  const statsOf = key => stats(all.map(sample => sample[key]));
  const received = result.inputs.filter(event => event.eventAt >= result.start);
  const confirmed = received.filter(event => event.frameAt !== null);
  const activeOffer = offered.filter(event => event.offeredEpochMs >= result.timeOrigin + result.start &&
    event.offeredEpochMs <= result.timeOrigin + result.end);
  return { activeCpuMs: statsOf('activeCpuWorkMs'), cullCpuMs: statsOf('cpuCullMs'),
    renderEncodeMs: statsOf('renderEncodeMs'), renderSubmitMs: statsOf('renderSubmitMs'),
    computeEncodeMs: statsOf('computeEncodeMs'), mapWaitMs: statsOf('mapWaitMs'), readbackHostMs: statsOf('readbackHostMs'),
    fullReadbackStageMs: statsOf('stageReadMs'), packUploadMs: statsOf('packUploadMs'), wallToSubmitMs: statsOf('wallToSubmitMs'),
    submittedFrameMs: statsOf('submitIntervalMs'), rafIntervalMs: statsOf('rafIntervalMs'), throttleWaitMs: statsOf('throttleWaitMs'),
    queueCompletionMs: statsOf('queueCompletionMs'), uploadBytes: statsOf('uploadBytes'),
    readbackBytes: statsOf('readbackBytes'), issuedCommands: statsOf('drawCalls'), indirectCommands: statsOf('indirectDrawCalls'),
    dispatches: statsOf('dispatches'), measuredNonzeroDraws: stats(all.map(sample => sample.visibleCount === null ? null : sample.drawCalls)),
    measuredDrawnInstances: statsOf('visibleCount'), setupMs: result.renderer.setup.totalMs, firstDrawMs: result.firstDrawMs,
    logicalGpuBytes: result.renderer.memory ? Object.values(result.renderer.memory).reduce((sum, value) => sum + value, 0) : null,
    inputHandlerMs: stats(received.map(event => event.handlerAt - event.eventAt)),
    inputFrameMs: stats(confirmed.map(event => event.frameAt - event.eventAt)),
    inputCoverage: { offered: offered.length, activeOffered: activeOffer.length, received: received.length,
      confirmed: confirmed.length, coalesced: received.length - confirmed.length },
  };
}

async function trial(workload, variant, block, order) {
  const start = { study: 'H25', revision, environmentId, scenario: workload.id, seed: workload.seed,
    block, trial: order, variant, phase: 'cold-plus-warm' };
  try {
    return await pageScope(async (page, context) => {
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const evaluating = page.evaluate(options => window.runH25(options), { workload, variant, owlText });
      void evaluating.catch(() => {});
      const armed = await Promise.race([
        page.waitForFunction(() => window.h25Phase === 'armed', null, { timeout: 40_000 }).then(() => true),
        evaluating.then(() => false),
      ]);
      if (!armed) return { ...start, ...await evaluating };
      const cdp = await context.newCDPSession(page);
      const epoch = Date.now() + 55;
      await page.evaluate(value => { window.h25GoAt = value; }, epoch);
      const offerMs = campaign === 'smoke' ? 100 : protocol.input.offerMs;
      const [result, offered] = await wrapTimeout(Promise.all([evaluating, drive(cdp, epoch, { offerMs })]),
        120_000, 'H25 trial did not settle');
      const failures = [...errors, ...(result.errors ?? [])];
      if (result.outcome !== 'completed' || failures.length) return { ...start, outcome: 'failed', failures, result, offered };
      assert.equal(result.samples.length, workload.frames);
      if (variant === 'resident') {
        assert.ok(result.samples.every(sample => sample.readbackBytes === 0 && sample.indirectDrawCalls === result.world.groups));
      }
      const a = proof?.cases.find(item => item.id === workload.id);
      return { ...start, outcome: 'completed', metrics: metrics(result, offered), result, offered,
        correctness: { passed: a?.controls.find(control => control.variant === variant).outcome === 'completed',
          reference: a ? 'separate accepted frustum/raster audit' : 'unbound smoke; see separate diagnostic record' } };
    });
  } catch (error) {
    return { ...start, outcome: 'failed', reason: String(error) };
  }
}

function ratio(baseline, candidate) {
  return Number.isFinite(baseline) && Number.isFinite(candidate) && candidate > 0 ? baseline / candidate : null;
}

function compare(control, candidate) {
  if (!control?.metrics || !candidate.metrics) return null;
  const a = control.metrics, b = candidate.metrics;
  const cpu = ratio(a.activeCpuMs?.p50, b.activeCpuMs?.p50);
  const frame = ratio(a.submittedFrameMs?.p95, b.submittedFrameMs?.p95);
  return { block: candidate.block, cpu, frame,
    cpuPassed: cpu !== null && cpu >= 1 / (1 - protocol.gates.cpuReduction),
    framePassed: frame !== null && frame >= protocol.gates.frameRatio };
}

function summarize() {
  return { study: 'H25', campaign, scenarios: scenarios.map(workload => {
    const cases = rows.filter(row => row.scenario === workload.id);
    return { ...workload, realized: proof?.cases.find(item => item.id === workload.id)?.realized ?? null,
      variants: variantsFor(workload).map(variant => {
        const configurations = cases.filter(row => row.variant === variant);
        const completed = configurations.filter(row => row.outcome === 'completed');
        const pairs = variant === 'babylon' ? [] : completed
          .map(row => compare(cases.find(control => control.block === row.block && control.variant === 'cpu'), row)).filter(Boolean);
        const field = (name, quantile) => stats(completed.map(row => quantile ? row.metrics[name]?.[quantile] : row.metrics[name]));
        return { variant, completed: completed.length, failed: configurations.filter(row => row.outcome === 'failed').length,
          unsupported: configurations.filter(row => row.outcome === 'unsupported').length,
          activeCpuP50Ms: field('activeCpuMs', 'p50'), submittedFrameP95Ms: field('submittedFrameMs', 'p95'),
          inputP95Ms: field('inputFrameMs', 'p95'), cullCpuP50Ms: field('cullCpuMs', 'p50'),
          renderEncodeP50Ms: field('renderEncodeMs', 'p50'), renderSubmitP50Ms: field('renderSubmitMs', 'p50'),
          computeEncodeP50Ms: field('computeEncodeMs', 'p50'), readbackP50Ms: field('fullReadbackStageMs', 'p50'),
          mapWaitP50Ms: field('mapWaitMs', 'p50'), readbackHostP50Ms: field('readbackHostMs', 'p50'),
          wallToSubmitP50Ms: field('wallToSubmitMs', 'p50'),
          packUploadP50Ms: field('packUploadMs', 'p50'), queueCompletionP50Ms: field('queueCompletionMs', 'p50'),
          issuedCommands: field('issuedCommands', 'p50'), measuredNonzeroDraws: field('measuredNonzeroDraws', 'p50'),
          measuredDrawnInstances: field('measuredDrawnInstances', 'p50'), indirectCommands: field('indirectCommands', 'p50'),
          uploadBytesP50: field('uploadBytes', 'p50'), readbackBytesP50: field('readbackBytes', 'p50'),
          logicalGpuBytes: field('logicalGpuBytes'), setupP50Ms: field('setupMs'), firstDrawP50Ms: field('firstDrawMs'),
          inputCoverage: Object.fromEntries(['offered', 'activeOffered', 'received', 'confirmed', 'coalesced']
            .map(key => [key, completed.reduce((sum, row) => sum + row.metrics.inputCoverage[key], 0)])),
          pairedCpuMedianRatio: percentile(pairs.map(item => item.cpu), .50),
          pairedFrameMedianRatio: percentile(pairs.map(item => item.frame), .50),
          cpuFasterBlocks: pairs.filter(item => item.cpu > 1).length,
          frameFasterBlocks: pairs.filter(item => item.frame > 1).length, pairs };
      }) };
  }) };
}

try {
  const type = browserName === 'firefox' ? firefox : chromium;
  browser = await type.launch({ channel, args, headless: true });
  environment.browser = browser.version();
  if (browserName === 'chromium') {
    const cdp = await browser.newBrowserCDPSession();
    try {
      const system = await cdp.send('SystemInfo.getInfo');
      environment.gpu = system.gpu.devices.map(({ vendorId, deviceId, vendorString, deviceString, driverVersion }) =>
        ({ vendorId, deviceId, vendorString, deviceString, driverVersion }));
      environment.features = system.gpu.featureStatus;
    } finally { await cdp.detach(); }
  }
  environmentId = digest(JSON.stringify(environment));
  write('environment.json', { ...environment, environmentId });

  if (campaign === 'lifecycle') {
    const result = await lifecycle();
    write('lifecycle.json', result);
    console.log(out, result.outcome);
    if (result.outcome !== 'completed') process.exitCode = 1;
  } else if (campaign === 'audit') {
    if (!await audit()) process.exitCode = 1;
    console.log(out);
  } else if (campaign === 'profile') {
    const results = [];
    for (const workload of scenarios) {
      const ticks = [0, 5, 11, 23, 31, 47];
      const data = await pageScope(page => wrapTimeout(page.evaluate(options => window.profileH25(options),
        { workload, owlText, variants: variantsFor(workload), ticks }), 120_000, 'H25 profile timed out'));
      results.push(data);
      write('profile.json', results);
    }
    if (results.some(item => item.reports.some(report => report.outcome === 'failed'))) process.exitCode = 1;
    console.log(out);
  } else {
    if (campaign === 'smoke' && !await audit()) process.exitCode = 1;
    for (let block = 1; block <= blocks; block++) {
      for (const [index, scenario] of scenarios.entries()) {
        const eligible = variantsFor(scenario);
        const shift = (block - 1 + index) % eligible.length;
        const order = [...eligible.slice(shift), ...eligible.slice(0, shift)];
        for (const [position, variant] of order.entries()) {
          const row = await trial(scenario, variant, block, position + 1);
          appendFileSync(rawPath, JSON.stringify(row) + '\n');
          rows.push(row);
          if (row.outcome !== 'completed') console.error(row.scenario, row.variant, row.reason ?? row.failures);
        }
      }
      write('summary.json', summarize());
      console.log('H25 block', block, out);
    }
    if (rows.some(row => row.outcome !== 'completed')) process.exitCode = 1;
    console.log(out, { completed: rows.filter(row => row.outcome === 'completed').length, total: rows.length });
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
