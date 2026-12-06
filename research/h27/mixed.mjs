import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createBrowserMemoryProbe } from '../../scripts/browser-memory.mjs';

async function bounded(task, description) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      task,
      delay(30_000, undefined, { signal: timer.signal }).then(() => { throw new Error(`${description} timed out`); }),
    ]);
  } finally { timer.abort(); }
}

async function openMixed(browser, config, diagnostics) {
  const context = await browser.newContext({ viewport: config.viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeBinding('__voxkeraDriveInput', ({ page }) => page.keyboard.press('KeyD'));
    await page.addInitScript(config.installTerrainReplay, config.terrainTrace);
    await page.goto(`${config.origin}/?model-benchmark=batch&runtime-model-pipeline=worker-2${diagnostics ? '&model-diagnostics=read' : ''}`);
    await page.waitForFunction(() => window.__voxkeraModelBatch);
    await page.evaluate(async ({ sources, terrainURL }) => {
      await window.__voxkeraModelBatch.setSources(sources);
      const frame = document.createElement('iframe');
      frame.id = 'h27-terrain';
      frame.src = terrainURL;
      frame.style.cssText = 'position:fixed;bottom:0;right:0;width:320px;height:240px;pointer-events:none;border:0';
      document.body.append(frame);
    }, { sources: config.sources, terrainURL: config.terrainURL });
    await page.waitForFunction(() => document.getElementById('h27-terrain').contentWindow.__voxkeraTerrain);
    assert.equal(await page.evaluate(() => Boolean(window.__voxkeraModelDiagnostics)), diagnostics);
    return { context, page, errors };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function mixedTrial(page, config, verify = false, fault = null) {
  const result = await bounded(page.evaluate(async ({ seed, verify, fault }) => {
    const api = window.__voxkeraModelBatch;
    const terrain = document.getElementById('h27-terrain').contentWindow.__voxkeraTerrain;
    if (fault === 'main-block') {
      window.addEventListener('keydown', () => {
        const until = performance.now() + 80;
        while (performance.now() < until) { /* deliberate test-only stall */ }
      }, { capture: true, once: true });
    }
    const audit = fault === 'publish-delay' ? { publicationDelayMs: 120 }
      : fault === 'retain-resource' ? { retainResource: true } : undefined;
    const stamps = [];
    let ticking;
    const collect = () => {
      stamps.push(performance.now());
      ticking = requestAnimationFrame(collect);
    };
    const start = performance.now();
    ticking = requestAnimationFrame(collect);
    try {
      const [model, ground] = await Promise.all([
        api.run(16, 'unique', verify, 'start', undefined, audit), window.__h27PlayTerrain(terrain, seed),
      ]);
      const finish = performance.now();
      const instrumented = window.__voxkeraModelDiagnostics?.get_pipeline_snapshot();
      if (verify) ground.audit = await terrain.inspect();
      const released = api.releaseAuditResources();
      return { model, ground, start, finish, input: model.load.input, origin: performance.timeOrigin,
        cadence: stamps.slice(1).map((value, i) => value - stamps[i]), instrumented, released,
        terrainMemory: terrain.memoryState() };
    } finally { cancelAnimationFrame(ticking); }
  }, { seed: config.seed, verify, fault }), 'Mixed workload');
  const { model, ground, input, start, finish, origin } = result;
  assert.ok(input?.at <= input?.handledAt && input?.handledAt <= input?.renderedAt);
  assert.ok(model.models.length === 16 && model.models.every(parts => parts.activeMeshes > 0));
  assert.deepEqual(model.jobs.map(job => job.hash), config.sourceHashes.slice(0, 16));
  assert.equal(ground.change.edits.length, 1);
  assert.deepEqual([ground.pick?.x, ground.pick?.y, ground.pick?.z, ground.pick?.material], [31, 31, 8, 2]);
  assert.deepEqual(result.released, model.baseline);
  if (fault !== 'retain-resource') {
    assert.deepEqual(model.afterDisposal, model.baseline);
    assert.equal(model.remainingInstances, 0);
  }
  const delta = ground.timeOrigin - origin;
  const overlap = Math.min(model.readyRenderAt, ground.change.rendered.end + delta) -
    Math.max(model.startedAt, ground.gen.startedAt + delta);
  assert.ok(overlap > 0);
  const metrics = {
    wallMs: finish - start, fullReadyMs: Math.max(model.readyRenderAt, ground.change.rendered.end + delta) -
      Math.min(model.startedAt, ground.gen.startedAt + delta),
    inputHandlerMs: input.handledAt - input.at, inputFrameMs: input.renderedAt - input.at,
    longestTaskMs: model.load.longTasksSupported ? Math.max(0, ...model.load.longTasks.map(task => task.durationMs)) : null,
    modelReadyMs: model.readyRenderAt - model.startedAt, overlapMs: overlap,
    publishAndSpawnWindowMs: model.acceptedAt - (Math.max(...model.jobs.map(({ timing }) => timing.preparedAt)) - origin),
    retainedGeometries: model.afterDisposal.geometries - model.baseline.geometries,
    remainingTrackedInstances: model.remainingInstances,
    frameIntervalMs: config.frameStats(result.cadence),
    modelPreparedPeakBytes: model.runtime.peakPreparedBytes, terrainGeometryBytes: result.terrainMemory.geometryBytes,
    stageTotalsMs: Object.fromEntries(['queueMs', 'compileMs', 'meshMs', 'packMs', 'transportMs', 'publishWaitMs', 'submitMs']
      .map(stage => [stage, model.jobs.reduce((sum, { timing }) => sum + timing[stage], 0)])),
  };
  return { metrics, ...result };
}

async function w6(page, teardown = false) {
  const value = await bounded(page.evaluate(teardown =>
    window.__voxkeraModelBatch.cancelRuntime(teardown), teardown), 'Worker cancellation');
  assert.ok(value.active.active > 0);
  assert.ok(value.settled.every(state => state === 'rejected'));
  assert.equal(value.state.preparedBytes + value.state.active + value.state.waiting + value.state.reservedBytes, 0);
  if (teardown) {
    assert.ok(value.disposed && Object.values(value.after).every(count => count === 0));
    assert.equal(value.state.workersStarted, value.state.workersStopped);
  } else assert.deepEqual(value.before, value.after);
  return value;
}

export async function assertOverload(page, smallSource) {
  const quota = await bounded(page.evaluate(source =>
    window.__voxkeraModelBatch.checkRuntimeQuotas(source), smallSource), 'Overload fixture');
  assert.equal(quota.status.rejectedByQuota, 3);
  assert.equal(quota.status.peakReservedBytes, quota.limits.maxPreparedBytes);
  assert.ok(quota.spawned > 0 && quota.spawned < 64);
  assert.equal(quota.status.reservedBytes + quota.status.preparedBytes + quota.status.sourceBytes + quota.status.spawning, 0);
  return quota;
}

async function restingFrames(page, count) {
  return page.evaluate(count => new Promise(resolve => {
    const stamps = [];
    function tick(stamp) {
      stamps.push(stamp);
      if (stamps.length > count) resolve(stamps.slice(1).map((value, i) => value - stamps[i]));
      else requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }), count);
}

export async function diagnosticsPair(browser, config, block) {
  const profiles = [];
  for (const diagnostics of block % 2 ? [false, true] : [true, false]) {
    const { context, page, errors } = await openMixed(browser, config, diagnostics);
    try {
      const warmup = await mixedTrial(page, config, true);
      const idle = await restingFrames(page, config.smoke ? 12 : 120);
      const samples = [];
      for (let trial = 0; trial < (config.smoke ? 1 : 5); trial++) samples.push(await mixedTrial(page, config));
      const report = samples.at(-1).instrumented;
      assert.equal(diagnostics, Boolean(report?.operationId));
      if (diagnostics) assert.equal(report.outcome, 'completed');
      assert.deepEqual(errors, []);
      profiles.push({ diagnostics, idle, warmup, samples, report });
    } finally { await context.close(); }
  }
  assert.deepEqual(profiles[0].warmup.model.fingerprints, profiles[1].warmup.model.fingerprints);
  assert.deepEqual(profiles[0].warmup.ground.audit.meshHashes, profiles[1].warmup.ground.audit.meshHashes);
  return profiles;
}

export function pairSummary(pairs, { stats, frameStats }) {
  const measure = {
    idleFrame: row => frameStats(row.idle).p95,
    mixedFrame: row => frameStats(row.samples.flatMap(sample => sample.cadence)).p95,
    inputFrame: row => stats(row.samples.map(sample => sample.metrics.inputFrameMs)).p95,
    fullReady: row => stats(row.samples.map(sample => sample.metrics.fullReadyMs)).p50,
    entireOperation: row => stats(row.samples.map(sample => sample.metrics.wallMs)).p50,
  };
  return Object.fromEntries(Object.entries(measure).map(([key, measure]) => {
    const off = pairs.map(pair => measure(pair.find(row => !row.diagnostics)));
    const on = pairs.map(pair => measure(pair.find(row => row.diagnostics)));
    return [key, { off, on, medianOffMs: stats(off).p50, medianOnMs: stats(on).p50,
      percentChange: stats(on.flatMap((ms, index) => off[index] > 0 ? [(ms / off[index] - 1) * 100] : [])).p50 }];
  }));
}

export async function regressionControls(browser, config) {
  const { context, page, errors } = await openMixed(browser, config, false);
  try {
    await mixedTrial(page, config, true);
    const controls = [];
    for (const fault of ['main-block', 'publish-delay', 'retain-resource']) {
      const baseline = await mixedTrial(page, config);
      const candidate = await mixedTrial(page, config, false, fault);
      const a = baseline.metrics, b = candidate.metrics;
      const detected = {
        'main-block': b.inputHandlerMs >= a.inputHandlerMs + 65 && b.longestTaskMs >= 65,
        'publish-delay': b.publishAndSpawnWindowMs >= a.publishAndSpawnWindowMs + 65,
        'retain-resource': b.retainedGeometries > a.retainedGeometries,
      }[fault];
      controls.push({ fault, detected, baseline, candidate });
    }
    assert.deepEqual(errors, []);
    return controls;
  } finally { await context.close(); }
}

export async function endurance(browser, config, seconds, record) {
  const { context, page, errors } = await openMixed(browser, config, false);
  let probe;
  const targetCadenceMs = 3000;
  try {
    const clean = await mixedTrial(page, config, true);
    const initialHash = clean.ground.audit.contentHash;
    probe = await createBrowserMemoryProbe(browser, page);
    const start = performance.now();
    const initial = await probe.snapshot();
    record({ outcome: 'completed', operation: 'memory', elapsedMs: 0, snapshot: initial });
    let nextMemory = 60_000;
    let cycle = 0;
    const stableMetrics = [];
    while (performance.now() - start < seconds * 1000) {
      const cycleStart = performance.now();
      cycle++;
      const trial = await mixedTrial(page, config);
      const cancelled = await w6(page);
      const quota = cycle % 20 === 1 ? await assertOverload(page, config.smallSource) : undefined;
      assert.deepEqual(errors, []);
      const elapsedMs = performance.now() - start;
      if (elapsedMs <= 60_000) stableMetrics.push(trial.metrics);
      record({ outcome: 'completed', operation: 'cycle', cycle, elapsedMs, metrics: trial.metrics,
        cancelled: { jobs: cancelled.settled.length, state: cancelled.state }, quota, frames: trial.cadence });
      if (elapsedMs >= nextMemory) {
        record({ outcome: 'completed', operation: 'memory', elapsedMs, snapshot: await probe.snapshot() });
        nextMemory += 60_000;
      }
      const waitMs = Math.max(0, Math.min(targetCadenceMs - (performance.now() - cycleStart), seconds * 1000 - elapsedMs));
      if (waitMs) await delay(waitMs);
    }
    const elapsedMs = performance.now() - start;
    const final = await mixedTrial(page, config, true);
    assert.equal(final.ground.audit.contentHash, initialHash);
    assert.deepEqual(final.model.fingerprints, clean.model.fingerprints);
    const beforeDispose = await probe.snapshot();
    const disposed = await w6(page, true);
    const afterCharacterDispose = await probe.snapshot();
    const terrainDisposed = await page.evaluate(() => {
      const iframe = document.getElementById('h27-terrain');
      const terrain = iframe.contentWindow.__voxkeraTerrain;
      terrain.clear();
      const counts = terrain.memoryState();
      iframe.remove();
      window.__voxkeraDispose();
      return counts;
    });
    const afterFullTeardown = await probe.snapshot();
    assert.equal(terrainDisposed.geometryBytes, 0);
    assert.deepEqual(errors, []);
    return { seconds, elapsedMs, cycle, beforeDispose, afterCharacterDispose, afterFullTeardown,
      afterFinalTerrainClear: terrainDisposed, disposed,
      steadyFirstMinute: { samples: stableMetrics.length, fullReadyMs: config.stats(stableMetrics.map(sample => sample.fullReadyMs)),
        inputFrameMs: config.stats(stableMetrics.map(sample => sample.inputFrameMs)) } };
  } finally {
    await probe?.close();
    await context.close();
  }
}

export async function allocationProfile(browser, config) {
  const { context, page, errors } = await openMixed(browser, config, false);
  const cdp = await context.newCDPSession(page);
  const memory = await createBrowserMemoryProbe(browser, page);
  try {
    await mixedTrial(page, config, true);
    await memory.collectGarbage();
    const before = await memory.snapshot();
    await cdp.send('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true });
    const result = await mixedTrial(page, config);
    const { profile } = await cdp.send('HeapProfiler.stopSampling');
    const during = await memory.snapshot();
    await memory.collectGarbage();
    const afterGC = await memory.snapshot();
    assert.deepEqual(errors, []);
    return { before, during, afterGC, result: result.metrics, profile,
      scope: 'CDP page target, 8 KiB sampling, excludes separate Worker heaps' };
  } finally {
    await cdp.detach();
    await memory.close();
    await context.close();
  }
}
