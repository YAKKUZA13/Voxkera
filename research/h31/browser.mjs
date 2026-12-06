import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, version } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pipeline as pipe } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createGzip } from 'node:zlib';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { root, walk } from '../../scripts/lib.mjs';
import { policyIds } from './admission.mjs';
import { browserAdmission as limits, engineDefaults, browserCases, seedBase, timeline } from './fixtures.mjs';
import { verifyEvents, summarizeEvents, distribution } from './oracle.mjs';

const options = parseArgs({ options: {
  mode: { type: 'string' }, blocks: { type: 'string' }, output: { type: 'string' }, cases: { type: 'string' },
  rate: { type: 'string' }, channel: { type: 'string' }, angle: { type: 'string' },
  'endurance-seconds': { type: 'string' }, 'endurance-candidate': { type: 'string' },
} }).values;
const mode = options.mode ?? 'smoke';
assert.ok(['smoke', 'calibration', 'primary', 'endurance'].includes(mode));
const blocks = Number(options.blocks ?? (mode === 'primary' ? 7 : 1));
const rate = Number(options.rate ?? 32);
const enduranceSeedBase = seedBase + 100_000;
const enduranceMs = Number(options['endurance-seconds'] ?? 900) * 1000;
const longCandidate = options['endurance-candidate'] ?? 'multi-resource';
assert.ok(policyIds.includes(longCandidate) && longCandidate !== 'actual');
assert.ok(Number.isSafeInteger(blocks) && blocks >= 1);
assert.ok(Number.isSafeInteger(rate) && rate > 0);
assert.ok(Number.isSafeInteger(enduranceMs) && enduranceMs >= 1000);
const channel = options.channel ?? (process.platform === 'win32' ? 'msedge' : undefined);
const angle = options.angle ?? (process.platform === 'win32' ? 'd3d11' : undefined);
assert.ok([undefined, 'd3d11', 'gl', 'swiftshader'].includes(angle));
const args = angle ? ['--use-angle=' + angle] : [];
if (angle === 'swiftshader') args.push('--enable-unsafe-swiftshader');
const filter = options.cases?.split(',') ?? (mode === 'smoke'
  ? ['mixed', 'generation-switch', 'slow-consumer', 'burst-10x'] : browserCases.map(item => item.id));
const scenarios = browserCases.filter(item => filter.includes(item.id));
assert.ok(scenarios.length && filter.every(name => scenarios.some(item => item.id === name)));

const study = fileURLToPath(new URL('.', import.meta.url));
const parent = resolve(root, options.output ?? 'artifacts/research/h31');
mkdirSync(parent, { recursive: true });
const out = mkdtempSync(join(parent, 'browser-' + mode + '-'));
const raw = join(out, 'trials.ndjson');
const write = (file, value) => writeFileSync(join(out, file + '.json'), JSON.stringify(value, null, 2) + '\n');
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const viewport = { width: 1280, height: 800 };
const rows = [];
let server, browser, environmentId;

function trace(spec, seed) {
  let random = seed >>> 0;
  let knight = 0;
  const offered = timeline({ sustainable: rate, initialMs: 180, burstMs: 200, steadyMs: 470, ...spec });
  return offered.map((at, index) => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const source = spec.mix === 'small' || random / 2 ** 32 < .55 ? 0 : 1 + knight++ % 16;
    return { id: 'job-' + index, at, source, generation: spec.switchAt !== undefined && at >= spec.switchAt ? 1 : 0,
      priority: spec.priorities && index % 4 === 1 ? 'high' : 'normal', required: !spec.priorities || index % 3 !== 2 };
  });
}
function record(row, data) {
  appendFileSync(raw, JSON.stringify({ ...row, ...(data ? { details: data } : {}) }) + '\n');
  rows.push(row);
}

async function newPage() {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/browser.html');
  await page.waitForFunction(() => window.__h31);
  const calibration = await page.evaluate(() => window.__h31.prepare());
  assert.deepEqual(errors, []);
  return { page, errors, calibration };
}

async function runTrial(host, spec, variant, block, offered, trial = 1) {
  const { page, errors, calibration } = host;
  const seed = (mode === 'endurance' ? enduranceSeedBase : seedBase) + block;
  const traceId = digest(JSON.stringify(offered));
  const identity = { study: 'H31', revision, environmentId, scenario: spec.id, variant,
    block, trial, seed, traceId, phase: mode === 'endurance' ? 'steady-with-warmup' : 'warm' };
  const cancel = new AbortController();
  const replay = page.evaluate(({ variant, spec, offered }) => window.__h31.replay(variant, spec, offered), { variant, spec, offered });
  void replay.catch(() => {});
  const inputWindowMs = (spec.initialMs ?? 180) + (spec.burstMs ?? 200) + (spec.steadyMs ?? 470);
  const inputOffsets = Array.from({ length: Math.floor((inputWindowMs - 75) / 62) + 1 }, (_, index) => 35 + index * 62);
  const input = (async () => {
    const sent = [];
    try {
      await page.waitForFunction(() => window.__h31.active(), null, { polling: 10, timeout: 8000 });
      const start = performance.now();
      for (const target of inputOffsets) {
        const remaining = target - (performance.now() - start);
        if (remaining > 0) await delay(remaining, null, { signal: cancel.signal });
        if (cancel.signal.aborted) break;
        sent.push({ target, dispatchedAt: performance.now() - start });
        await page.keyboard.press('KeyD');
      }
      if (!cancel.signal.aborted) await page.evaluate(() => window.__h31.inputDone());
    } catch (error) {
      if (!cancel.signal.aborted) throw error;
    }
    return sent;
  })();
  void input.catch(() => {});
  try {
    const [data, inputSent] = await Promise.race([
      Promise.all([replay, input]),
      delay(55_000, null, { signal: cancel.signal }).then(() => { throw new Error('trial timeout'); }),
    ]);
    const controlled = variant === 'multi-resource';
    const proof = verifyEvents(data.events, offered, { publicBaseline: variant === 'actual', maxActive: limits.maxActive,
      ...(controlled ? { readySlots: limits.readySlots, readyBytes: limits.readyBytes } : {}) });
    assert.deepEqual(errors, []);
    assert.deepEqual(data.errors, []);
    assert.equal(data.owned + data.templates + data.admission.active + data.admission.waiting + data.ready.slots + data.ready.bytes, 0);
    assert.equal(data.admission.waitingDescriptorBytes + Object.values(data.admission.extra).reduce((a, b) => a + b, 0), 0);
    assert.equal(data.quota.sourceBytes + data.quota.active + data.quota.waiting + data.quota.preparedBytes +
      data.quota.reservedBytes + data.quota.spawning + data.quota.publication.queuedSteps, 0);
    assert.ok(data.packets.every(packet => packet.preparedPacketBytes === packet.preparationGeometryBytes + packet.metadataBytes));
    const inputSamples = data.inputs.filter(sample => Number.isFinite(sample.frameAt));
    const activeInput = inputSamples.filter(sample => sample.duringWork);
    for (const sample of inputSamples) assert.ok(sample.eventAt <= sample.handlerAt && sample.handlerAt <= sample.frameAt);
    assert.ok(inputSamples.length > 0, 'No trusted input-to-frame samples');
    assert.equal(inputSent.length, inputOffsets.length, 'Incomplete fixed trusted input stream');
    assert.equal(data.events.filter(event => event.kind === 'offered').length, offered.length);
    const counts = summarizeEvents(data.events);
    const stats = {
      ...counts, inputToFrameMs: distribution(inputSamples.map(row => row.frameAt - row.eventAt)),
      inputToHandlerMs: distribution(inputSamples.map(row => row.handlerAt - row.eventAt)),
      inputDuringWorkToFrameMs: distribution(activeInput.map(row => row.frameAt - row.eventAt)),
      fixedInputAttempts: inputSent.length, fixedInputUnconfirmed: inputSent.length - inputSamples.length,
      frames: distribution(data.frames), frameBudgetMisses: data.frames.filter(ms => ms > 1000 / 60).length,
      timeToWorkerMs: distribution(data.packets.map(row => row.workerDispatchedAt - row.offeredAt)),
      inputWithoutObservedFrame: data.inputs.length - inputSamples.length,
      peak: data.peak, overcommitDurationMs: data.overcommitDurationMs, overcommitCount: data.overcommitCount,
      externalPeakWaiting: data.admission.peakWaiting, enginePeakWaiting: data.quota.peakWaiting,
      reservePeakBytes: variant === 'actual' ? data.quota.peakReservedBytes : data.admission.peakReserved,
      queuedDescriptorPeakBytes: data.admission.peakWaitingDescriptorBytes,
      recoveryMs: data.recoveryMs, durationMs: data.durationMs,
    };
    record({ ...identity, outcome: 'completed', metrics: stats, correctness: proof },
      { offered, calibration, inputWindowMs, inputSent, ...data });
    return { stats, proof };
  } catch (error) {
    record({ ...identity, outcome: error.message === 'trial timeout' ? 'timeout' : 'failed',
      error: error.stack, metrics: {}, correctness: { passed: false } }, { offered });
    throw error;
  } finally {
    cancel.abort();
    await input;
  }
}

async function withPage(work) {
  const host = await newPage();
  try {
    const result = await work(host);
    const cleanup = await host.page.evaluate(() => window.__h31.dispose());
    appendFileSync(join(out, 'cleanup.ndjson'), JSON.stringify(cleanup) + '\n');
    assert.ok(cleanup.sceneDisposed && cleanup.meshes + cleanup.materials + cleanup.transformNodes === 0);
    assert.equal(cleanup.pipeline.workersStarted, cleanup.pipeline.workersStopped);
    assert.equal(cleanup.pipeline.active + cleanup.pipeline.waiting + cleanup.pipeline.reservedBytes + cleanup.pipeline.preparedBytes, 0);
    return result;
  }
  finally { await host.page.close(); }
}

function summary() {
  const valid = rows.filter(row => row.outcome === 'completed');
  return [...new Set(valid.map(row => row.scenario))].map(scenario => {
    const group = valid.filter(row => row.scenario === scenario);
    return policyIds.flatMap(variant => {
      const current = group.filter(row => row.variant === variant);
      const baseline = group.filter(row => row.variant === 'actual');
      if (!current.length) return [];
      function paired(metric, direction) {
        const ratios = current.flatMap(row => {
          const base = baseline.find(other => other.block === row.block && other.traceId === row.traceId);
          const lhs = metric(row.metrics), rhs = base && metric(base.metrics);
          return lhs > 0 && rhs > 0 ? [direction === 'lower' ? rhs / lhs : lhs / rhs] : [];
        });
        return { ...distribution(ratios), wins: ratios.filter(ratio => ratio > 1).length };
      }
      return [{ scenario, variant, blocks: current.length,
        completed: distribution(current.map(row => row.metrics.requiredCompletionFraction)),
        usefulThroughput: distribution(current.map(row => row.metrics.usefulThroughput).filter(Number.isFinite)),
        axis: ['accountedBytes', 'queuedSourceBytes', 'preparedPacketBytes', 'ownedGeometryBytes', 'pendingTemplateGeometryBytes', 'readySpawnBytes']
          .map(key => ({ key, ...distribution(current.map(row => row.metrics.peak[key])) })),
        peakReductionPair: paired(value => value.peak.accountedBytes, 'lower'),
        usefulThroughputPair: paired(value => value.usefulThroughput, 'higher'),
        inputFixedP95: distribution(current.map(row => row.metrics.inputToFrameMs.p95).filter(Number.isFinite)),
        inputFixedP95Pair: paired(value => value.inputToFrameMs.p95, 'lower'),
        inputActiveP95: distribution(current.map(row => row.metrics.inputDuringWorkToFrameMs.p95).filter(Number.isFinite)),
        inputActiveP95Pair: paired(value => value.inputDuringWorkToFrameMs.p95, 'lower'),
        inputObservations: current.reduce((sums, row) => ({
          sent: sums.sent + row.metrics.fixedInputAttempts,
          confirmed: sums.confirmed + row.metrics.inputToFrameMs.n,
          duringWork: sums.duringWork + row.metrics.inputDuringWorkToFrameMs.n,
        }), { sent: 0, confirmed: 0, duringWork: 0 }),
        overcommitDurationMs: distribution(current.map(row => row.metrics.overcommitDurationMs)),
      }];
    });
  });
}

try {
  const bundle = join(out, 'build');
  const vite = { root: study, configFile: false, logLevel: 'error',
    build: { outDir: bundle, emptyOutDir: false, rollupOptions: { input: join(study, 'browser.html') } } };
  await build(vite);
  server = await preview({ ...vite, preview: { host: '127.0.0.1', port: 0, open: false, strictPort: true } });
  browser = await chromium.launch({ channel, headless: true, args });
  const session = await browser.newBrowserCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  await session.detach();
  const gpuRenderer = gpu.auxAttributes?.glRenderer ?? null;
  let powerPlan = null;
  if (process.platform === 'win32') {
    try { powerPlan = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).match(/([0-9a-f-]{36})(.*)$/im)?.[0] ?? null; }
    catch { /* Optional metadata. */ }
  }
  const system = { browser: browser.version(), gpuRenderer, gpu: gpu.devices, softwareRenderer: gpuRenderer === null ? null :
    /swiftshader|llvmpipe|basic render/i.test(gpuRenderer), angle: angle ?? null, args, headless: true, node: process.version,
    channel: channel ?? 'playwright', viewport, dpr: 1, powerPlan, cpu: cpus()[0]?.model, threads: availableParallelism(), os: version() };
  const browserMode = await withPage(({ page }) =>
    page.evaluate(() => ({ crossOriginIsolated, secure: isSecureContext, visible: document.visibilityState === 'visible' })));
  const environment = { ...system, ...browserMode };
  environmentId = digest(JSON.stringify(environment));
  write('environment', { environmentId, ...environment });
  const lockHash = digest(readFileSync(join(root, 'package-lock.json')));
  const provenance = Object.fromEntries(walk(bundle).map(file => [relative(bundle, file), digest(readFileSync(file))]));
  const sourceHashes = Object.fromEntries(walk(study).filter(file => /\.(mjs|html)$/.test(file))
    .map(file => [relative(study, file), digest(readFileSync(file))]));
  const enginePackages = ['voxel-babylon', 'voxel-core', 'engine-recipe'].map(name => {
    const base = join(root, 'node_modules', '@voxkera', name);
    return [name, { version: JSON.parse(readFileSync(join(base, 'package.json'))).version,
      entrySha256: digest(readFileSync(join(base, 'dist/index.js'))),
      ...(name === 'voxel-babylon' ? { workerSha256: digest(readFileSync(join(base, 'dist/runtime-model-worker.js'))) } : {}) }];
  });
  write('config', { revision, dirty: git('status', '--short', '--untracked-files=normal'), mode, blocks, scenarios, rate,
    engineDefaults, limits, baseline: 'actual-public-runtime-model-pipeline', seedBase, enduranceSeedBase, enduranceMs, longCandidate, lockHash,
    provenance, sourceHashes, enginePackages: Object.fromEntries(enginePackages) });

  if (mode === 'endurance') {
    for (const variant of ['actual', longCandidate]) await withPage(async host => {
      const cdp = await host.page.context().newCDPSession(host.page);
      const samples = [{ elapsedMs: 0, cycle: 0, heap: await cdp.send('Runtime.getHeapUsage') }], began = performance.now();
      let cycle = 0, nextSample = 30_000;
      try {
        while (performance.now() - began < enduranceMs) {
          const switchAt = cycle % 5 === 4 ? 230 : undefined;
          const spec = { id: 'overload-recovery', mix: 'mixed', multiplier: [2, 5, 10][cycle % 3],
            initialMs: 160, burstMs: 180, steadyMs: 360, priorities: true, switchAt };
          await runTrial(host, spec, variant, cycle, trace(spec, enduranceSeedBase + cycle), cycle + 1);
          cycle++;
          const elapsedMs = performance.now() - began;
          if (elapsedMs >= nextSample) {
            samples.push({ elapsedMs, cycle, heap: await cdp.send('Runtime.getHeapUsage') });
            nextSample = elapsedMs + 30_000;
            write(variant + '-endurance', { outcome: 'running', cycles: cycle, elapsedMs, samples });
          }
        }
        const elapsedMs = performance.now() - began;
        await cdp.send('HeapProfiler.collectGarbage');
        samples.push({ elapsedMs, cycle, heap: await cdp.send('Runtime.getHeapUsage'), afterForcedGC: true });
        write(variant + '-endurance', { outcome: 'completed', cycles: cycle, elapsedMs, samples });
      } finally { await cdp.detach(); }
    });
  } else if (mode === 'calibration') {
    for (const sustainable of [24, 32, 48, 64]) {
      const spec = { id: 'sustainable-' + sustainable, mix: 'mixed', multiplier: 1 };
      const regular = trace({ ...spec, sustainable, initialMs: 0, burstMs: 0, steadyMs: 1200 }, seedBase);
      await withPage(host => runTrial(host, spec, 'actual', 1, regular));
    }
  } else {
    for (let block = 1; block <= blocks; block++) {
      const order = scenarios.map((_, index) => scenarios[(index + block - 1) % scenarios.length]);
      for (const spec of order) {
        const offered = trace(spec, seedBase + block);
        const variants = block % 2 ? policyIds : policyIds.toReversed();
        for (const variant of variants) await withPage(host => runTrial(host, spec, variant, block, offered));
      }
    }
  }
} catch (error) {
  write('failure', { error: error.stack });
  process.exitCode = 1;
  console.error(error);
} finally {
  if (rows.length) {
    write('summary', { mode, rate, blocks, completed: rows.filter(row => row.outcome === 'completed').length,
      count: rows.length, outcomes: summary(),
      unavailable: { deviceVRAM: 'Only logical scene geometry byte counts', workerScratch: 'Private Worker and V8 allocations',
        beforeDisplay: 'rendered scene timestamp only', processRSS: 'Not sampled in this configuration',
        cold: 'Public pipeline uses equal per-context explicit model warmup' } });
    await pipe(createReadStream(raw), createGzip(), createWriteStream(raw + '.gz'));
  }
  await browser?.close();
  await server?.close();
  console.log(out);
}

