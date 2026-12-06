import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium, firefox } from 'playwright';
import { build, preview } from 'vite';
import { sources } from './fixtures.mjs';

const { values } = parseArgs({ options: {
  campaign: { type: 'string' }, scenarios: { type: 'string' }, variants: { type: 'string' }, blocks: { type: 'string' },
  channel: { type: 'string' }, 'firefox-executable': { type: 'string' }, angle: { type: 'string' }, output: { type: 'string' }, 'build-only': { type: 'boolean' },
} });
const folder = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const protocol = JSON.parse(readFileSync(path.join(folder, 'protocol.json'), 'utf8'));
const input = protocol.input;
const campaign = values.campaign ?? 'main';
assert.ok(['main', 'smoke', 'calibration', 'lifecycle'].includes(campaign));
const selection = values.scenarios?.split(',') ?? (campaign === 'smoke'
  ? ['burst-1', 'mixed-192', 'worker-unique-16'] : campaign === 'calibration' ? ['burst-100', 'mixed-192'] : null);
const scenarios = protocol.scenarios.filter(scenario => !selection || selection.includes(scenario.id));
assert.ok(scenarios.length && (!selection || scenarios.length === selection.length));
const variants = values.variants?.split(',') ?? (campaign === 'smoke' ? ['stock', 'time-2', 'priority-4'] :
  campaign === 'calibration' ? protocol.calibration : protocol.family);
assert.ok(variants.every(variant => protocol.calibration.includes(variant)));
const blocks = Number(values.blocks ?? (campaign === 'main' ? protocol.mainBlocks : 1));
assert.ok(Number.isInteger(blocks) && blocks >= 1 && blocks <= 32);
const channel = values.channel ?? (process.platform === 'win32' ? 'msedge' : undefined);
const angle = values.angle ?? (process.platform === 'win32' ? 'd3d11' : undefined);
const args = angle === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] :
  angle ? ['--use-angle=' + angle] : [];
const destination = path.resolve(root, values.output ?? 'artifacts/research/h30');
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, campaign + '-'));
const outDir = path.join(out, 'dist');
const digest = value => createHash('sha256').update(value).digest('hex');
const hash = file => digest(readFileSync(file));
const write = (file, value) => writeFileSync(path.join(out, file), JSON.stringify(value, null, 2) + '\n');
const git = (...arguments_) => execFileSync('git', arguments_, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
assert.equal(revision, protocol.revision);
const { manifest, exactW1Hashes, originalHash } = sources();
const require = createRequire(import.meta.url);
const packageEntries = Object.fromEntries(['@voxkera/voxel-babylon', '@voxkera/voxel-core', '@voxkera/engine-recipe']
  .map(name => {
    const file = require.resolve(name);
    return [name, { entry: file, sha256: hash(file), package: JSON.parse(readFileSync(path.join(path.dirname(file), '../package.json'), 'utf8')).version }];
  }));
const worker = path.join(path.dirname(packageEntries['@voxkera/voxel-babylon'].entry), 'runtime-model-worker.js');
const config = { campaign, selection, scenarios, variants, blocks, protocol, exactW1Hashes, originalHash,
  sourceManifest: Object.fromEntries(Object.entries(manifest).map(([key, { source, ...item }]) => [key, item])) };
const environment = { revision, dirtyWorkingTree: git('status', '--short'), node: process.version, os: os.version(),
  cpu: os.cpus()[0].model, logicalCpus: os.availableParallelism(), args, headless: true, channel: channel ?? 'playwright',
  playwright: require('playwright/package.json').version,
  babylon: require('@babylonjs/core/package.json').version,
  viewport: input.viewport, dpr: input.dpr, packageEntries, workerSha256: hash(worker), lockSha256: hash(path.join(root, 'package-lock.json')),
  sourceHashes: Object.fromEntries(readdirSync(folder).filter(file => /\.(mjs|html|json)$/.test(file))
    .map(file => [file, hash(path.join(folder, file))])),
};
if (process.platform === 'win32') {
  try {
    environment.powerScheme = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).trim()
      .match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\s+\([^)]+\)/i)?.[0] ?? null;
  } catch { environment.powerScheme = null; }
}

await build({ root: folder, configFile: false, base: './', logLevel: 'error',
  build: { outDir, emptyOutDir: false, rollupOptions: { input: path.join(folder, 'index.html') } },
});
copyFileSync(worker, path.join(outDir, 'runtime-model-worker.js'));
environment.buildHashes = Object.fromEntries(readdirSync(outDir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name))
  .map(file => [path.relative(outDir, file).split(path.sep).join('/'), hash(file)]));
write('config.json', config);
write('environment.json', environment);
if (values['build-only']) { console.log(out); process.exit(0); }

const server = await preview({
  root: folder, configFile: false, logLevel: 'silent', build: { outDir },
  preview: { host: '127.0.0.1', port: 0, strictPort: true, headers: {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
});
const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/';
const rawPath = path.join(out, 'trials.ndjson');
const tables = [];
const references = new Map();
let browser, environmentId, life;

function percentile(values, proportion) {
  const valuesSorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  return valuesSorted.length ? valuesSorted[Math.ceil(valuesSorted.length * proportion) - 1] : null;
}

function stats(values) {
  const list = values.filter(Number.isFinite);
  return list.length ? { n: list.length, p50: percentile(list, .50), p95: percentile(list, .95),
    p99: percentile(list, .99), max: Math.max(...list) } : null;
}

function metrics(result, offered) {
  const activeInputs = result.input.filter(event => event.eventAt >= result.phaseStarted && event.eventAt <= result.phaseEnded);
  const successfulInputs = activeInputs.filter(event => event.frameAt !== null);
  const markerInputs = result.input.filter(event => event.frameAt !== null);
  const offeredInputOffsets = offered.map(event => event.offeredEpochMs - result.timeOrigin - result.phaseStarted);
  const frames = result.frames.filter(frame => frame.at >= result.phaseStarted &&
    frame.previousVisibleAt !== null && frame.previousVisibleAt <= result.phaseEnded);
  const visibleIntervals = frames.map(frame => frame.visibleIntervalMs).filter(Number.isFinite);
  const firstFrameAfterStart = result.frames.find(frame => frame.at >= result.phaseStarted);
  const idleTail = result.frames.filter(frame => frame.at > result.phaseEnded);
  const readyTimes = result.jobs.filter(job => job.visibleAt !== undefined).map(job => job.visibleAt);
  const oldest = result.jobs.map(job => job.publishedAt - job.offeredAt);
  const cap = protocol.gate.frameMs;
  const stockCPU = new Map();
  if (result.operations.length === 0) {
    // Stock steps use the public runtime's rAF + timer. Attribute each measured
    // synchronous step to the interval between consecutive scene renders.
    let index = 0;
    for (const job of result.jobs.toSorted((a, b) => a.startedAt - b.startedAt)) {
      while (index < result.frames.length - 1 && result.frames[index].at < job.startedAt) index++;
      stockCPU.set(index, (stockCPU.get(index) ?? 0) + job.stockCpuMs);
    }
  }
  return {
    durationMs: result.phaseEnded - result.phaseStarted,
    usefulObjectsPerSecond: result.jobs.length * 1000 / (result.phaseEnded - result.phaseStarted),
    visibleFirstMs: Math.min(...readyTimes) - result.phaseStarted,
    visibleAllExpectedMs: Math.max(...readyTimes) - result.phaseStarted,
    offeredToPublishedMs: stats(oldest),
    prepareToFirstFrameMs: stats(result.jobs.filter(job => job.visibleAt !== undefined)
      .map(job => job.visibleAt - Math.max(job.offeredAt, job.templateAt))),
    readyQueueWaitMs: stats(result.jobs.map(job => job.startedAt - job.readyAt)),
    priorityReadyMs: stats(result.jobs.filter(job => job.priority === 2).map(job => Math.max(job.publishedAt, job.visibleAt) - job.offeredAt)),
    individualSpawnCpuMs: stats(result.jobs.map(job => job.spawnCpuMs)),
    publicationCpuMsPerActiveFrame: stats(result.operations.length ? result.operations.map(batch => batch.cpuMs) : [...stockCPU.values()]),
    activeInputMs: stats(successfulInputs.map(event => event.frameAt - event.eventAt)),
    activeInputHandlerMs: stats(activeInputs.map(event => event.handlerAt - event.eventAt)),
    activeInputCount: activeInputs.length, activeInputMarkerCount: successfulInputs.length,
    activeInputSamples: activeInputs.map(event => [
      event.eventAt - result.phaseStarted, event.frameAt === null ? null : event.frameAt - event.eventAt,
    ]),
    offeredInputOffsets,
    offerWindowCoverage: {
      offered: offered.length, received: result.input.length, confirmed: markerInputs.length,
      unreceived: Math.max(0, offered.length - result.input.length),
      coalesced: result.input.length - markerInputs.length,
    },
    offerWindowInputMs: stats(result.input.filter(event => event.frameAt !== null).map(event => event.frameAt - event.eventAt)),
    activeFrameMs: stats(visibleIntervals),
    activeRafIntervalMs: stats(frames.map(frame => frame.intervalMs)),
    startToFirstSubmittedFrameMs: firstFrameAfterStart ? firstFrameAfterStart.at - result.phaseStarted : null,
    fullStartBoundary: frames.some(frame => frame.previousVisibleAt <= result.phaseStarted && result.phaseStarted <= frame.at),
    fullEndBoundary: frames.some(frame => frame.previousVisibleAt <= result.phaseEnded && result.phaseEnded <= frame.at),
    idleTailFrameMs: stats(idleTail.map(frame => frame.intervalMs)),
    frameBudgetMissRatio: visibleIntervals.length ? visibleIntervals.filter(interval => interval > cap).length / visibleIntervals.length : null,
    drawCallsPerFrame: stats(frames.map(frame => frame.drawCalls)),
    bufferUploadBytes: result.upload.bytes,
    indivisibleOver4Ms: result.jobs.filter(job => job.spawnCpuMs > 4).length,
    maxReadyBytes: result.settled.peakBytes, maxReadyCount: result.settled.peakCount, maxProducerPending: result.peakPending,
    actualPeakPreparedBytes: result.runtimeAtFinish.peakPreparedBytes,
    delayedBeforeReadyMs: stats(result.jobs.map(job => job.readyAt - Math.max(job.templateAt, job.offeredAt))),
  };
}

function check(result, scenario) {
  assert.equal(result.outcome, 'completed', JSON.stringify({ ...result.correctness, actorProofs: undefined }));
  const proof = result.correctness;
  assert.equal(proof.count, scenario.count);
  assert.equal(proof.uniqueActors, scenario.count);
  assert.equal(proof.visibleObserved, Math.min(64, scenario.count));
  for (const item of proof.actorProofs) {
    assert.equal(item.parts.length, manifest[item.templateKey].parts);
    assert.deepEqual(item.graph, manifest[item.templateKey].graph);
    assert.equal(proof.allTemplateHashes[item.templateKey], manifest[item.templateKey].hash);
  }
  const semanticDigest = digest(JSON.stringify(proof.actorProofs));
  if (references.has(scenario.id)) assert.equal(references.get(scenario.id), semanticDigest);
  else references.set(scenario.id, semanticDigest);

  const state = new Map(), leases = new Map();
  let bytes = 0, peak = 0, peakCount = 0, settled = 0, inReady = 0, previous = result.phaseStarted;
  for (const [event, id, generation, leaseId, size, at] of result.trace) {
    assert.equal(generation, 1);
    assert.ok(at >= previous);
    previous = at;
    if (event === 'ready_accepted') {
      assert.equal(state.has(id), false);
      state.set(id, 'ready');
      if (!leases.has(leaseId)) { bytes += size; leases.set(leaseId, 0); }
      leases.set(leaseId, leases.get(leaseId) + 1);
      inReady++;
      peak = Math.max(peak, bytes);
      peakCount = Math.max(peakCount, inReady);
      assert.ok(bytes <= protocol.caps.readyBytes && inReady <= protocol.caps.readyCount);
    } else if (event === 'publish_started') {
      assert.equal(state.get(id), 'ready');
      state.set(id, 'publishing');
    } else if (event === 'published') {
      assert.equal(state.get(id), 'publishing');
      const refs = leases.get(leaseId) - 1;
      if (refs === 0) { bytes -= size; leases.delete(leaseId); }
      else leases.set(leaseId, refs);
      inReady--;
      state.set(id, 'published');
      settled++;
    } else assert.fail('Unexpected event in success trace: ' + event);
  }
  assert.equal(settled, scenario.count);
  assert.equal(peak, result.settled.peakBytes);
  assert.equal(peakCount, result.settled.peakCount);
  assert.equal(leases.size + bytes + inReady, 0);
  assert.ok(result.jobs.every(job => job.templateAt <= job.readyAt && job.offeredAt <= job.readyAt &&
    job.readyAt <= job.startedAt && job.startedAt <= job.publishedAt));
  assert.ok(result.jobs.every(job => job.window === Math.floor(job.id / protocol.caps.readyCount) + 1));
  assert.equal(result.runtimeAtFinish.publication.queuedSteps + result.runtimeAtFinish.preparedBytes, 0);
  if (scenario.source.startsWith('worker-')) assert.deepEqual(result.workerTimings.map(job => job.sourceHash).sort(),
    (scenario.source === 'worker-unique' ? [...exactW1Hashes] : [exactW1Hashes[0]]).sort());
  return semanticDigest;
}

async function drive(cdp, epoch, offerWindowMs) {
  const events = [], replies = [];
  for (let index = 1; index * input.intervalMs < offerWindowMs; index++) {
    await delay(Math.max(0, epoch + index * input.intervalMs - Date.now()));
    const right = index % 2 === 0;
    const timestamp = Date.now() / 1000;
    const params = { code: right ? 'KeyD' : 'KeyA', key: right ? 'd' : 'a', timestamp,
      windowsVirtualKeyCode: right ? 68 : 65 };
    events.push({ code: params.code, plannedOffsetMs: index * input.intervalMs, offeredEpochMs: timestamp * 1000 });
    replies.push(Promise.allSettled([
      cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...params }),
      cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...params }),
    ]));
  }
  const rejected = (await Promise.all(replies)).flat().filter(row => row.status === 'rejected');
  if (rejected.length) throw rejected[0].reason;
  return events;
}

async function timebox(task, ms, reason) {
  const controller = new AbortController();
  try {
    return await Promise.race([task, delay(ms, undefined, { signal: controller.signal }).then(() => { throw new Error(reason); })]);
  } finally { controller.abort(); }
}

async function trial(scenario, variant, block, order) {
  const entry = { study: 'H30', revision, environmentId, variant, block, trial: order, seed: protocol.seed,
    scenario: scenario.id, phase: scenario.phase, stage: 'instance-spawn', offerWindowMs: input.scenarioWindows[scenario.id] ?? input.offerWindowMs };
  const ctx = await browser.newContext({ viewport: input.viewport, deviceScaleFactor: input.dpr });
  let result, offered;
  const pageErrors = [];
  try {
    const page = await ctx.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => typeof window.runH30 === 'function');
    await page.locator('#scene').focus();
    const cdp = await ctx.newCDPSession(page);
    const workload = page.evaluate(options => window.runH30(options), {
      scenario, variant, caps: protocol.caps, sources: manifest,
      offerWindowMs: input.scenarioWindows[scenario.id] ?? input.offerWindowMs,
    });
    // Attach early to preserve the original error if setup fails before arming.
    void workload.catch(() => {});
    await Promise.race([page.waitForFunction(() => window.h30Phase === 'armed', null, { timeout: 15_000 }), workload]);
    const epoch = Date.now() + 85;
    await page.evaluate(epoch => { window.h30GoAt = epoch; }, epoch);
    const resolved = await timebox(Promise.all([workload, drive(cdp, epoch, input.scenarioWindows[scenario.id] ?? input.offerWindowMs)]), 55_000, 'H30 trial timed out');
    [result, offered] = resolved;
    assert.deepEqual(pageErrors, []);
    const semanticDigest = check(result, scenario);
    return { ...entry, outcome: 'completed', metrics: metrics(result, offered), correctness: {
      passed: true, reference: 'published scene graph, pick and byte-accounting replay hash', semanticDigest },
    offered, result };
  } catch (error) {
    return { ...entry, outcome: 'failed', reason: String(error), pageErrors, offered, result };
  } finally { await ctx.close(); }
}

async function actualVisibility(targetBrowser) {
  const ctx = await targetBrowser.newContext({ viewport: input.viewport, deviceScaleFactor: input.dpr });
  try {
    const first = await ctx.newPage();
    await first.goto(url);
    await first.waitForFunction(() => typeof window.startH30Hidden === 'function');
    await first.evaluate(source => window.startH30Hidden(source), manifest.small.source);
    const cover = await ctx.newPage();
    await cover.bringToFront();
    await delay(1200);
    const initial = await first.evaluate(() => window.h30HiddenStatus());
    if (initial.submittedAt === undefined) {
      return { outcome: 'unsupported', reason: 'Driven page was never reported hidden', initial };
    }
    if (campaign === 'lifecycle') await delay(58_800);
    const background = await first.evaluate(() => window.h30HiddenStatus());
    await first.bringToFront();
    await first.waitForFunction(() => window.h30HiddenStatus().settleAt !== undefined, null, { timeout: 10_000 });
    const resumed = await first.evaluate(() => window.h30HiddenStatus());
    await first.evaluate(() => window.h30HiddenClose());
    return { outcome: resumed.status === 'completed' && resumed.count === 24 && resumed.queue.spawning === 0 &&
      resumed.events.some(item => item.visibility === 'visible' && item.at > background.submittedAt) ? 'completed' : 'failed',
    background, resumed };
  } catch (error) {
    return { outcome: 'failed', reason: String(error) };
  } finally { await ctx.close(); }
}

async function lifecycle() {
  const ctx = await browser.newContext({ viewport: input.viewport, deviceScaleFactor: input.dpr });
  const rows = [];
  let paused = null;
  try {
    for (const candidate of ['immediate', 'fixed-16', 'time-2', 'priority-4']) {
      const page = await ctx.newPage();
      try {
        await page.goto(url);
        await page.waitForFunction(() => typeof window.verifyH30Lifecycle === 'function');
        rows.push(await timebox(page.evaluate(({ source, candidate }) => window.verifyH30Lifecycle(source, candidate),
          { source: manifest.small.source, candidate }), 25_000, 'H30 lifecycle timed out'));
      } catch (error) { rows.push({ candidate, outcome: 'failed', reason: String(error) }); }
      finally { await page.close(); }
    }
    if (campaign === 'lifecycle') {
      const page = await ctx.newPage();
      try {
        await page.goto(url);
        await page.waitForFunction(() => typeof window.verifyH30FramePause === 'function');
        paused = await timebox(page.evaluate(source => window.verifyH30FramePause(source, 60_000),
          manifest.small.source), 85_000, 'Frame pause control timed out');
      } catch (error) { paused = { outcome: 'failed', reason: String(error) }; }
      finally { await page.close(); }
    }
  } finally { await ctx.close(); }
  const hidden = await actualVisibility(browser);
  let firefoxHidden = null;
  if (campaign === 'lifecycle' && hidden.outcome === 'unsupported') {
    const exe = values['firefox-executable'] ?? firefox.executablePath();
    if (!existsSync(exe)) firefoxHidden = { outcome: 'unsupported', reason: 'Playwright Firefox executable unavailable', executable: exe };
    else {
      let other;
      try {
        other = await firefox.launch({ headless: true, executablePath: exe, timeout: 8_000 });
        firefoxHidden = { browser: other.version(), executable: exe, ...await actualVisibility(other) };
      } catch (error) { firefoxHidden = { outcome: 'unsupported', reason: String(error), executable: exe }; }
      finally { await other?.close(); }
    }
  }
  return { rows, hidden, firefoxHidden, paused,
    passed: rows.every(row => row.outcome === 'completed') && hidden.outcome !== 'failed' &&
      firefoxHidden?.outcome !== 'failed' && (campaign !== 'lifecycle' || paused?.outcome === 'completed') };
}


const relative = (baseline, candidate) => Number.isFinite(baseline) && Number.isFinite(candidate) && baseline > 0
  ? (baseline - candidate) / baseline : null;

function compare(stock, row) {
  if (!stock?.metrics || !row.metrics) return null;
  const a = stock.metrics, b = row.metrics;
  const matchedMs = Math.min(a.durationMs, b.durationMs, stock.offerWindowMs, row.offerWindowMs);
  const matching = input => {
    const received = input.activeInputSamples.filter(([offset]) => offset <= matchedMs);
    const confirmed = received.flatMap(([, lag]) => Number.isFinite(lag) ? [lag] : []);
    const offered = input.offeredInputOffsets.filter(offset => offset >= 0 && offset <= matchedMs).length;
    return { received: received.length, confirmed: confirmed.length, offered,
      coalesced: received.length - confirmed.length,
      markerCoverage: offered ? Math.min(1, confirmed.length / offered) : null,
      lag: percentile(confirmed, .95) };
  };
  const stockInput = matching(a), candidateInput = matching(b);
  const inputCoveragePass = candidateInput.markerCoverage !== null && stockInput.markerCoverage !== null &&
    candidateInput.markerCoverage >= stockInput.markerCoverage;
  const inputEffect = relative(stockInput.lag, candidateInput.lag);
  const frameEffect = relative(a.frameBudgetMissRatio, b.frameBudgetMissRatio);
  const exactDurationRegression = a.durationMs > 0 ? b.durationMs / a.durationMs - 1 : null;
  const priorityRegression = Number.isFinite(a.priorityReadyMs?.p95) && Number.isFinite(b.priorityReadyMs?.p95)
    ? b.priorityReadyMs.p95 / a.priorityReadyMs.p95 - 1 : null;
  return { inputEffect, matchedMs, stockInput, candidateInput, inputCoveragePass, frameEffect, exactDurationRegression, priorityRegression,
    passing: (inputCoveragePass && inputEffect !== null && inputEffect >= protocol.gate.inputReduction ||
      frameEffect !== null && frameEffect >= protocol.gate.frameMissReduction) &&
      exactDurationRegression !== null && exactDurationRegression <= protocol.gate.completionRegression &&
      priorityRegression !== null && priorityRegression <= protocol.gate.priorityReadyRegression };
}

function summary() {
  return { study: 'H30', campaign, scenarios: scenarios.map(scenario => {
    const same = tables.filter(table => table.scenario === scenario.id);
    return { ...scenario, variants: variants.map(variant => {
      const rows = same.filter(row => row.variant === variant);
      const completed = rows.filter(row => row.outcome === 'completed');
      const pairs = completed.map(row => compare(same.find(stock => stock.block === row.block && stock.variant === 'stock'), row)).filter(Boolean);
      return { variant, completed: completed.length, failed: rows.length - completed.length,
        p95ActiveInputMs: stats(completed.map(row => row.metrics.activeInputMs?.p95)),
        p95OfferedWindowInputMs: stats(completed.map(row => row.metrics.offerWindowInputMs?.p95)),
        p95ActiveFrameMs: stats(completed.map(row => row.metrics.activeFrameMs?.p95)),
        startToFirstSubmittedFrameMs: stats(completed.map(row => row.metrics.startToFirstSubmittedFrameMs)),
        capturedFullBoundaries: completed.filter(row => row.metrics.fullStartBoundary && row.metrics.fullEndBoundary).length,
        overallReadyMs: stats(completed.map(row => row.metrics.durationMs)),
        firstVisibleMs: stats(completed.map(row => row.metrics.visibleFirstMs)),
        lastOfExpectedVisibleMs: stats(completed.map(row => row.metrics.visibleAllExpectedMs)),
        expectedVisibleCount: Math.min(64, scenario.count),
        priorityP95ReadyMs: stats(completed.map(row => row.metrics.priorityReadyMs?.p95)),
        readyQueuePeakBytes: stats(completed.map(row => row.metrics.maxReadyBytes)),
        maxIndivisibleCpuMs: stats(completed.map(row => row.metrics.individualSpawnCpuMs.max)),
        inputObservations: completed.reduce((sum, row) => sum + row.metrics.activeInputMarkerCount, 0),
        offeredWindowCoverage: Object.fromEntries(['offered', 'received', 'confirmed', 'unreceived', 'coalesced']
          .map(key => [key, completed.reduce((sum, row) => sum + row.metrics.offerWindowCoverage[key], 0)])),
        passingBlocks: pairs.filter(pair => pair.passing).length,
        medianPairInputReduction: percentile(pairs.map(pair => pair.inputEffect), .50),
        medianPairMissReduction: percentile(pairs.map(pair => pair.frameEffect), .50),
        medianPairCompletionRegression: percentile(pairs.map(pair => pair.exactDurationRegression), .50),
        medianPairPriorityRegression: percentile(pairs.map(pair => pair.priorityRegression), .50),
        pairs };
    }) };
  }), lifecycle: life ?? null };
}

try {
  browser = await chromium.launch({ channel, args, headless: true });
  const session = await browser.newBrowserCDPSession();
  try {
    const system = await session.send('SystemInfo.getInfo');
    environment.browser = browser.version();
    environment.gpu = system.gpu.devices.map(({ vendorId, deviceId, vendorString, deviceString, driverVersion }) =>
      ({ vendorId, deviceId, vendorString, deviceString, driverVersion }));
    environment.gpuFeatures = system.gpu.featureStatus;
    environmentId = digest(JSON.stringify(environment));
  } finally { await session.detach(); }
  write('environment.json', { ...environment, environmentId });
  if (['smoke', 'lifecycle'].includes(campaign)) {
    life = await lifecycle();
    write('correctness.json', life);
  }
  if (campaign !== 'lifecycle') {
    for (let block = 1; block <= blocks; block++) {
      for (const [index, scenario] of scenarios.entries()) {
        const shift = (block - 1 + index) % variants.length;
        const order = [...variants.slice(shift), ...variants.slice(0, shift)];
        for (const [position, variant] of order.entries()) {
          const row = await trial(scenario, variant, block, position + 1);
          appendFileSync(rawPath, JSON.stringify(row) + '\n');
          tables.push({ scenario: row.scenario, variant, block, outcome: row.outcome, metrics: row.metrics, offerWindowMs: row.offerWindowMs });
          if (row.outcome !== 'completed') console.error(row.scenario, variant, row.reason);
        }
      }
      write('summary.json', summary());
      console.log('Finished H30 block', block, out);
    }
  }
  write('summary.json', summary());
  write('oracle.json', { references: Object.fromEntries(references), completed: tables.filter(row => row.outcome === 'completed').length,
    failed: tables.filter(row => row.outcome !== 'completed').length });
  const failures = tables.filter(row => row.outcome !== 'completed').length;
  console.log(out, { completed: tables.length - failures, failed: failures, lifecycle: life?.passed });
  if (failures || life?.passed === false) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
