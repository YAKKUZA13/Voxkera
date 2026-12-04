import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { createBrowserMemoryProbe } from './browser-memory.mjs';

const expectedChunks = Array.from({ length: 8 }, (_, id) => id);
const motions = ['walk', 'sprint', 'teleport', 'oscillate'];
const certified = new Map();
const goldenHashes = new Map();
const distance = (a, b) => Math.hypot(...a.map((value, dimension) => value - b[dimension]));

function checkRender(rendered, activeChunks) {
  assert.ok(rendered.end >= rendered.start);
  assert.ok(rendered.intervalMs > 0, 'Missing interval between terrain frames');
  assert.equal(new Set(rendered.visible).size, rendered.visible.length);
  for (const id of rendered.visible) assert.ok(activeChunks.includes(id), 'Rendered a chunk without a published mesh');
}

function measureBuild(name, attempt, sample) {
  assert.ok(attempt.rendered.start >= attempt.acceptedAt && attempt.acceptedAt >= attempt.startedAt);
  const stages = { prepareMs: 0, meshMs: 0, clipMs: 0, submitMs: 0, packMs: 0, materializeMs: 0, transferBytes: 0 };
  const writer = { allocatedBytes: 0, copiedBytes: 0, receiverCopiedBytes: 0, maxWorkerScratchBytes: 0 };
  for (const chunk of attempt.chunks) {
    assert.ok(chunk.startedAt >= attempt.startedAt && chunk.submittedAt <= attempt.acceptedAt);
    assert.equal(chunk.triangles, chunk.quads * 2);
    assert.equal(chunk.outputBytes === 0, chunk.quads === 0);
    for (const [phase, value] of Object.entries({
      prepareMs: chunk.times.haloMs + chunk.times.voxelMs,
      meshMs: chunk.times.meshMs,
      clipMs: chunk.times.clipMs,
      submitMs: chunk.submittedAt - chunk.submitStartedAt,
      packMs: chunk.times.packMs,
      materializeMs: chunk.times.materializeMs,
      transferBytes: chunk.outputTransferBytes,
    })) {
      assert.ok(value >= 0);
      stages[phase] += value;
    }
    if (chunk.writer) {
      writer.allocatedBytes += chunk.writer.allocatedBytes;
      writer.copiedBytes += chunk.writer.copiedBytes;
      writer.receiverCopiedBytes += chunk.writer.receiverCopiedBytes;
      writer.maxWorkerScratchBytes = Math.max(writer.maxWorkerScratchBytes, chunk.writer.scratchBytes);
    }
  }
  sample(`${name}.acceptedMs`, attempt.acceptedAt - attempt.startedAt);
  sample(`${name}.readyRenderMs`, attempt.rendered.end - attempt.startedAt);
  sample(`${name}.frameIntervalMs`, attempt.rendered.intervalMs);
  for (const [stage, value] of Object.entries(stages)) sample(`${name}.${stage}`, value);
  if (attempt.chunks.some(chunk => chunk.writer)) {
    for (const [metric, value] of Object.entries(writer)) sample(`${name}.writer.${metric}`, value);
  }
}

function audited(label, audit) {
  assert.match(audit.contentHash, /^[a-f\d]{64}$/);
  certify(label, audit);
}

function certify(label, audit) {
  const recorded = certified.get(label);
  if (recorded) assert.deepEqual(audit, recorded, `Non-deterministic terrain for ${label}`);
  else certified.set(label, audit);
}

function checkEdit(attempt, side) {
  const affected = expectedChunks.filter(id => {
    const x = (id % 4) * side, z = Math.floor(id / 4) * side;
    return attempt.edits.some(edit => edit.x >= x - 1 && edit.x <= x + side &&
      edit.z >= z - 1 && edit.z <= z + side);
  });
  assert.deepEqual(attempt.dirty, affected, 'Missing halo dependency or unnecessary rebuild');
  assert.deepEqual(attempt.chunks.map(chunk => chunk.chunk), affected);
  for (const chunk of attempt.chunks) assert.equal(chunk.epoch, attempt.epoch);
  assert.ok(attempt.edits.some(edit => edit.x === side - 1));
  assert.ok(attempt.edits.some(edit => edit.x === side));
  assert.ok(attempt.edits.every(edit => edit.from !== edit.to));
}

function measureMotion(result, steps, active, side, metric, sample) {
  assert.equal(result.frames.length, steps);
  const visible = new Set();
  const distances = [];
  for (const [index, frame] of result.frames.entries()) {
    checkRender(frame, active);
    assert.ok(frame.visible.length, 'Camera movement left terrain out of view');
    visible.add(frame.visible.join(','));
    if (index) distances.push(distance(result.frames[index - 1].position, frame.position));
    sample(`${metric}.frameIntervalMs`, frame.intervalMs);
    sample(`${metric}.renderCallMs`, frame.end - frame.start);
  }
  assert.ok(visible.size > 1, `Camera ${result.motion} never changed the active chunk set`);
  if (result.motion === 'teleport') assert.ok(distances.every(value => value >= side * 2), 'Teleport used interpolated positions');
  if (result.motion === 'oscillate') assert.ok(result.frames.every((frame, i) =>
    i % 2 ? frame.target[0] < side - .5 : frame.target[0] > side - .5), 'Camera failed to cross the seam');
  return distances.reduce((total, value) => total + value, 0) / distances.length;
}

function measureDiagnostics(prefix, attempt, sample) {
  const chunks = attempt.chunks;
  assert.ok(chunks.every(chunk => chunk.queue.waitMs >= 0));
  sample(`${prefix}.peakPendingChunks`, Math.max(...chunks.map(chunk => chunk.queue.pendingChunks)));
  sample(`${prefix}.peakPendingBytes`, Math.max(...chunks.map(chunk => chunk.queue.pendingBytes)));
  for (const chunk of chunks) sample(`${prefix}.queueAgeMs`, chunk.queue.waitMs);
  const ms = attempt.acceptedAt - attempt.startedAt;
  if (ms > 0) sample(`${prefix}.chunksPerSecond`, chunks.length * 1000 / ms);
  if (attempt.firstVisible) {
    assert.ok(attempt.firstVisible.start >= attempt.acceptedAt);
    assert.ok(attempt.firstVisible.end <= attempt.rendered.end || attempt.input?.renderedAt >= attempt.firstVisible.end);
    assert.ok(attempt.firstVisible.chunks.every(id => chunks.some(chunk => chunk.chunk === id)));
    sample(`${prefix}.firstDrawMs`, attempt.firstVisible.end - attempt.startedAt);
  }
  if (attempt.replacedChunks !== undefined) sample(`${prefix}.replacedChunks`, attempt.replacedChunks);
  if (attempt.input) {
    const { at, handledAt, renderedAt } = attempt.input;
    assert.ok(renderedAt >= handledAt && handledAt >= at);
    sample(`${prefix}.inputToFrameMs`, renderedAt - at);
    if (at >= attempt.startedAt && at <= attempt.acceptedAt) sample(`${prefix}.queuedInputToFrameMs`, renderedAt - at);
  }
}

function measureTelemetry(telemetry, expectedBytes, work, sample) {
  assert.equal(telemetry.frames.reduce((bytes, frame) => bytes + frame.uploadBytes, 0), expectedBytes,
    'Frame accounting lost submitted bytes');
  const gpuByFrame = new Map(telemetry.gpu.map(frame => [frame.start, frame.gpuMs]));
  for (const item of work) {
    const { label, start, end } = item;
    const frames = telemetry.frames.filter(frame => frame.start >= start && frame.start <= end);
    assert.ok(frames.length > 0, `No diagnostic frames in ${label}`);
    sample(`${label}.maxFrameGapMs`, Math.max(...frames.map(frame => frame.intervalMs ?? 0)));
    sample(`${label}.missed60HzSlots`, frames.reduce((total, frame) =>
      total + Math.max(0, Math.round((frame.intervalMs ?? 0) * 60 / 1000) - 1), 0));
    for (const frame of frames) {
      sample(`${label}.drawCalls`, frame.drawCalls);
      sample(`${label}.renderCpuMs`, frame.cpuMs);
      sample(`${label}.uploadBytesPerFrame`, frame.uploadBytes);
      const gpu = gpuByFrame.get(frame.start);
      if (gpu !== undefined && gpu > 0) sample(`${label}.positiveGpuFrameMs`, gpu);
    }
    if (telemetry.longTasksSupported) {
      const longTasks = telemetry.longTasks.filter(item => item.start < end && item.start + item.durationMs >= start);
      sample(`${label}.overlappingLongTasks`, longTasks.length);
    }
  }
  return {
    resolved: telemetry.gpu.length, zero: telemetry.gpu.filter(frame => frame.gpuMs === 0).length,
    disjoint: telemetry.gpuDisjoint, unresolved: telemetry.gpuUnresolved, saturated: telemetry.gpuSaturated,
  };
}

export async function replayTerrain(browser, origin, block, settings, sample, record, output, backend = 'scalar') {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  let memory;
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure().errorText}`));
    const url = new URL(origin);
    url.searchParams.set('terrain-benchmark', '1');
    url.searchParams.set('mesh-backend', backend);
    url.searchParams.set('mesh-workers', String(settings.workers ?? 4));
    if (settings.diagnostics) url.searchParams.set('terrain-diagnostics', '1');
    await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__voxkeraTerrain !== undefined);
    const timeOrigin = await page.evaluate(() => window.__voxkeraTerrain.timeOrigin);
    const write = event => record({ block, timeOrigin, ...event });
    const work = [], memorySamples = [];
    const compare = settings.compareMeshing || settings.compareBuffers || settings.compareScheduler;
    let expectedBytes = 0;
    const inputDuringBuild = { total: 0, queued: 0 };
    const snapshot = async label => {
      if (!memory) return;
      const terrain = await page.evaluate(() => window.__voxkeraTerrain.memoryState());
      const result = { label, terrain, ...(await memory.snapshot()) };
      memorySamples.push(result);
      if (settings.compareBuffers) {
        const processes = result.processes.filter(process => process.type === 'renderer');
        const privateBytes = processes.flatMap(process => Number.isFinite(process.privateBytes) ? [process.privateBytes] : []);
        const peakResident = processes.flatMap(process => Number.isFinite(process.peakResidentBytes) ? [process.peakResidentBytes] : []);
        if (privateBytes.length) sample(`memory.${label}.rendererPrivateBytes`, privateBytes.reduce((sum, value) => sum + value, 0));
        if (peakResident.length) sample(`memory.${label}.residentPeakBytes`, Math.max(...peakResident));
        sample(`memory.${label}.pageHeapBytes`, result.heap.usedSize);
        if (result.heap.backingStorageSize !== undefined) sample(`memory.${label}.pageBackingBytes`, result.heap.backingStorageSize);
      }
      write({ operation: 'memory', ...result });
    };
    const golden = async label => {
      if ((!settings.compareBuffers && !settings.compareScheduler) || block !== 1) return;
      const pixels = await page.locator('#terrain').screenshot();
      const sha256 = createHash('sha256').update(pixels).digest('hex');
      if (goldenHashes.has(label)) assert.equal(sha256, goldenHashes.get(label), `Different pixels in ${label}`);
      else {
        goldenHashes.set(label, sha256);
        writeFileSync(path.join(output, `golden-${label}.png`), pixels);
      }
      write({ operation: 'golden', label, sha256 });
    };
    if (settings.diagnostics) {
      await page.exposeBinding('__voxkeraTerrainDriveInput', ({ page }) => page.keyboard.press('KeyD'));
      memory = await createBrowserMemoryProbe(browser, page);
      await snapshot('start');
    }
    const account = attempt => { expectedBytes += attempt.chunks.reduce((total, chunk) => total + chunk.outputBytes, 0); };
    const capture = (label, attempt, countBytes = true) => {
      if (!settings.diagnostics) return;
      if (countBytes) account(attempt);
      work.push({ label, start: attempt.startedAt, end: attempt.rendered.start });
      measureDiagnostics(label, attempt, sample);
    };
    const cases = [];
    for (const settingsCase of settings.terrainCases) {
      const { side, fixture } = settingsCase;
      const name = `${fixture}-${side}`;
      const start = await page.evaluate(({ fixture, side, seed }) => window.__voxkeraTerrain.reset(fixture, side, seed),
        { fixture, side, seed: settings.seed });
      assert.equal(start.mesher.backend, backend, JSON.stringify(start.mesher));
      if (backend.startsWith('transfer')) assert.equal(start.mesher.workers, settings.workers);
      if (compare && backend.startsWith('transfer') && cases.length === 0) {
        sample('pool.coldStartupMs', start.mesher.startupMs);
      }
      const before = await page.evaluate(() => window.__voxkeraTerrain.inspect());
      audited(name, before);
      const active = start.chunks.filter(chunk => chunk.quads).map(chunk => chunk.chunk);
      assert.deepEqual(start.chunks.map(chunk => chunk.chunk), expectedChunks);
      assert.ok(start.chunks.every(chunk => chunk.epoch === 0 && chunk.inputBytes === (side + 2) ** 3));
      assert.equal(start.chunks.reduce((quads, chunk) => quads + chunk.quads, 0), before.quads);
      assert.equal(before.resources.meshes, active.length);
      assert.equal(before.resources.geometries, active.length);
      assert.equal(active.length, fixture === 'empty' ? 0 : expectedChunks.length);
      if (fixture === 'solid') assert.equal(before.unitFaces, (4 * 2 + 4 + 2) * side ** 2 * 2);
      if (fixture === 'checkerboard') assert.equal(before.unitFaces, 4 * side ** 3 * 6);
      if (fixture === 'mixed') assert.deepEqual(before.materials, [1, 2, 3]);
      checkRender(start.rendered, active);
      assert.equal(start.rendered.visible.length > 0, fixture !== 'empty');
      measureBuild(`${name}.initial`, start, sample);
      capture(`${name}.initial`, start);
      write({ operation: 'initial', ...start, audit: before });
      const stats = { ...settingsCase, ...before };

      if (fixture === 'mixed') {
        await golden(`${name}-initial`);
        if (block === 1 && side === 16 && backend === 'scalar') await page.screenshot({ path: path.join(output, 'terrain-mixed.png') });
        const average = {};
        for (const motion of motions) {
          const steps = settings.motionSteps[motion];
          const tour = await page.evaluate(({ motion, steps }) => window.__voxkeraTerrain.move(motion, steps), { motion, steps });
          average[motion] = measureMotion(tour, steps, active, side, `${name}.${motion}`, sample);
          if (settings.diagnostics) work.push({ label: `${name}.${motion}`, start: tour.startedAt, end: tour.frames.at(-1).start });
          write({ operation: 'motion', fixture, side, ...tour });
        }
        assert.ok(average.sprint > average.walk, 'The sprint did not move farther per frame');
        const edits = await page.evaluate(({ steps, verify, compare }) => window.__voxkeraTerrain.brush(steps, verify, compare),
          { steps: settings.brushSteps, verify: settings.checkEachEdit, compare: Boolean(compare) });
        assert.equal(edits.length, settings.brushSteps);
        assert.ok(edits.some(edit => edit.dirty.length === 4), 'The brush never tested a diagonal halo dependency');
        assert.ok(edits.some(edit => edit.dirty.length === 2), 'The brush never tested a simple seam');
        for (const edit of edits) {
          assert.equal(edit.epoch, edit.step);
          checkEdit(edit, side);
          checkRender(edit.rendered, active);
          assert.deepEqual(edit.resources, before.resources);
          if (settings.diagnostics) {
            assert.ok(edit.input?.renderedAt !== undefined, 'Trusted input was not rendered during the brush sequence');
            inputDuringBuild.total++;
            if (edit.input.at >= edit.startedAt && edit.input.at <= edit.acceptedAt) inputDuringBuild.queued++;
          }
          measureBuild(`${name}.brush`, edit, sample);
          capture(`${name}.brush`, edit);
          if (compare) {
            const label = `${name}.brush-${edit.dirty.length}`;
            measureBuild(label, edit, sample);
            capture(label, edit, false);
            assert.deepEqual(Object.keys(edit.meshHashes).map(Number), edit.dirty);
            assert.ok(Object.values(edit.meshHashes).every(hash => /^[a-f\d]{64}$/.test(hash)));
            certify(`${name}.edit-${edit.step}`, edit.meshHashes);
          }
          write({ operation: 'brush', fixture, side, ...edit });
        }
        const after = await page.evaluate(() => window.__voxkeraTerrain.inspect());
        assert.notEqual(after.contentHash, before.contentHash);
        assert.equal(after.epoch, settings.brushSteps);
        audited(`${name}.edited`, after);
        stats.afterBrush = after;
        write({ operation: 'audit-after-brush', fixture, side, ...after });
        await snapshot(`${name}-edited`);
        await golden(`${name}-edited`);
      }

      const disposed = await page.evaluate(() => window.__voxkeraTerrain.clear());
      assert.deepEqual(disposed, { meshes: 0, geometries: 0 });
      assert.deepEqual(errors, []);
      write({ operation: 'dispose', fixture, side, ...disposed });
      cases.push(stats);
    }
    if (compare) {
      for (const { fixture, side } of settings.batchProfiles) {
        for (const count of settings.batchSizes) {
          const label = `batch-${fixture}-${side}-${count}`;
          const setup = await page.evaluate(({ fixture, side, seed, count }) => window.__voxkeraTerrain.reset(fixture, side, seed, count),
            { fixture, side, seed: settings.seed, count });
          assert.equal(setup.mesher.backend, backend, JSON.stringify(setup.mesher));
          assert.equal(setup.chunks.length, count);
          account(setup);
          const attempt = await page.evaluate(() => window.__voxkeraTerrain.rebuild());
          assert.equal(attempt.chunks.length, count);
          assert.ok(attempt.chunks.every(chunk => backend === 'auto' ? ['scalar', 'transfer-exact'].includes(chunk.backend)
            : chunk.backend === backend));
          const active = attempt.chunks.filter(chunk => chunk.quads).map(chunk => chunk.chunk);
          assert.equal(active.length, fixture === 'empty' ? 0 : count);
          checkRender(attempt.rendered, active);
          assert.equal(attempt.rendered.visible.length > 0, fixture !== 'empty');
          measureBuild(label, attempt, sample);
          capture(label, attempt);
          const audit = await page.evaluate(() => window.__voxkeraTerrain.inspect());
          audited(label, audit);
          write({ operation: 'batch', fixture, side, count, ...attempt, audit });
          assert.deepEqual(await page.evaluate(() => window.__voxkeraTerrain.clear()), { meshes: 0, geometries: 0 });
        }
      }
    }
    if (!settings.diagnostics) return { block, cases };
    await snapshot('cleared');
    assert.deepEqual(memorySamples.at(-1).terrain, { meshes: 0, geometries: 0, geometryBytes: 0 });
    const telemetry = await page.evaluate(() => window.__voxkeraTerrain.telemetry(true));
    const gpu = measureTelemetry(telemetry, expectedBytes, work, sample);
    assert.ok(telemetry.frames.some(frame => frame.drawCalls > 0));
    assert.deepEqual(errors, []);
    write({ operation: 'diagnostics', ...telemetry, expectedBytes, inputDuringBuild });
    const admission = settings.compareScheduler ? await page.evaluate(() => window.__voxkeraTerrain.admissionStatus()) : undefined;
    if (admission) {
      assert.ok(admission.peakJobs <= settings.workers && admission.peakInputBytes <= 8 * 1024 ** 2);
      assert.ok(admission.peakReservedOutputBytes <= 128 * 1024 ** 2 && admission.peakDecodeBytes <= 64 * 1024 ** 2);
      assert.ok(admission.upload.peakJobs <= admission.uploadBudget.jobs);
      if (!admission.upload.oversized) assert.ok(admission.upload.peakBytes <= admission.uploadBudget.bytes);
      assert.equal(admission.abortListeners, 0);
      if (backend === 'auto') assert.ok(admission.scalar > 0 && admission.transfer > 0, 'Auto must exercise both backends');
      write({ operation: 'admission', ...admission });
    }
    return { block, cases, diagnostic: { memory: memorySamples, gpu, inputDuringBuild, expectedBytes }, admission };
  } finally {
    try { await memory?.close(); }
    finally { await context.close(); }
  }
}

const orders = [
  ['scalar', 'transfer', 'scalar-sliced'],
  ['transfer', 'scalar-sliced', 'scalar'],
  ['scalar-sliced', 'scalar', 'transfer'],
  ['transfer', 'scalar', 'scalar-sliced'],
  ['scalar', 'scalar-sliced', 'transfer'],
  ['scalar-sliced', 'transfer', 'scalar'],
];

const quantile = (sorted, p) => sorted[Math.ceil(sorted.length * p) - 1];
function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, p50: quantile(sorted, .5), p95: quantile(sorted, .95), p99: quantile(sorted, .99) };
}

async function checkFallback(browser, origin) {
  const page = await browser.newPage();
  try {
    await page.route('**/meshing-worker-*.js', route => route.abort());
    await page.goto(`${origin}/?terrain-benchmark=1&mesh-backend=transfer`);
    await page.waitForFunction(() => window.__voxkeraTerrain);
    const result = await page.evaluate(async () => {
      const terrain = window.__voxkeraTerrain;
      const result = await terrain.reset('mixed');
      return { status: result.mesher, meshHashes: (await terrain.inspect()).meshHashes, isolated: crossOriginIsolated };
    });
    assert.equal(result.isolated, false);
    assert.equal(result.status.backend, 'scalar');
    assert.ok(result.status.fallback);
    certify('mixed-16-fallback', result.meshHashes);
    assert.deepEqual(result.meshHashes, certified.get('mixed-16').meshHashes);
    return result.status;
  } finally { await page.context().close(); }
}

async function checkIndexWidths(browser, origin) {
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}/?terrain-benchmark=1&mesh-backend=transfer-exact`);
    await page.waitForFunction(() => window.__voxkeraTerrain);
    for (const [side, width] of [[16, 2], [32, 4]]) {
      const { chunks, mesher } = await page.evaluate(side => window.__voxkeraTerrain.reset('checkerboard', side, 417, 1), side);
      assert.equal(mesher.backend, 'transfer-exact');
      assert.equal(chunks[0].indexBytes, width);
    }
  } finally { await page.context().close(); }
}

async function checkSchedulerRecovery(browser, origin) {
  const exact = origin + '/?terrain-benchmark=1&mesh-backend=transfer-exact&mesh-workers=2';
  const page = await browser.newPage();
  try {
    await page.goto(exact);
    await page.waitForFunction(() => window.__voxkeraTerrain);
    const result = await page.evaluate(async () => {
      const terrain = window.__voxkeraTerrain;
      await terrain.reset('mixed', 32, 417, 1);
      const baseline = (await terrain.inspect()).meshHashes;
      terrain.injectWorkerFaults(1);
      await terrain.rebuild();
      const oneFailure = { hashes: (await terrain.inspect()).meshHashes, stats: terrain.admissionStatus() };
      terrain.injectWorkerFaults(2);
      const exhausted = await terrain.rebuild().then(() => null, error => String(error));
      const twoFailures = { hashes: (await terrain.inspect()).meshHashes, stats: terrain.admissionStatus() };
      await terrain.rebuild();
      const recovered = (await terrain.inspect()).meshHashes;
      const raced = await terrain.race({ points: [[15, 8, 15]] }, { points: [[15, 8, 15]] });
      await terrain.inspect();
      const stopped = await terrain.closeWorkers();
      return { baseline, oneFailure, exhausted, twoFailures, recovered, raced, stopped };
    });
    assert.deepEqual(result.oneFailure.hashes, result.baseline);
    assert.equal(result.oneFailure.stats.retries, 1);
    assert.equal(result.oneFailure.stats.faults, 1);
    assert.match(result.exhausted, /Injected terrain worker fault/);
    assert.equal(result.twoFailures.stats.retries, 2, 'The same job gets one retry');
    assert.equal(result.twoFailures.stats.faults, 3);
    assert.deepEqual(result.twoFailures.hashes, result.baseline);
    assert.deepEqual(result.recovered, result.baseline);
    assert.ok(result.stopped.cancelledCompute > 0, 'A transferred job must be cancelled while in flight');
    assert.ok(result.raced.scheduler.discarded > 0 && result.raced.chunks.every(chunk => chunk.epoch === result.raced.epoch));
    assert.equal(result.stopped.workersStarted, result.stopped.workersStopped);
    assert.equal(result.stopped.workerHandlers, 0);
    assert.equal(result.stopped.abortListeners, 0);

    await page.goto(exact + '&mesh-update=brick');
    await page.waitForFunction(() => window.__voxkeraTerrain);
    const upload = await page.evaluate(async () => {
      const terrain = window.__voxkeraTerrain;
      await terrain.reset('mixed', 16, 417);
      terrain.cancelNextUpload();
      const aborted = await terrain.rebuild().then(() => null, error => error.name);
      const cleared = terrain.memoryState();
      await terrain.rebuild();
      await terrain.inspect();
      return { aborted, cleared, stats: terrain.admissionStatus(), recovered: terrain.memoryState() };
    });
    assert.equal(upload.aborted, 'AbortError');
    assert.deepEqual(upload.cleared, { meshes: 0, geometries: 0, geometryBytes: 0 });
    assert.ok(upload.stats.upload.discardedMeshes > 0 && upload.recovered.meshes > 0);
    return { ...result, upload };
  } finally { await page.context().close(); }
}

async function gcControl(browser, origin, backend, workers) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  let session;
  try {
    await page.goto(`${origin}/?terrain-benchmark=1&mesh-backend=${backend}&mesh-workers=${workers}`);
    await page.waitForFunction(() => window.__voxkeraTerrain);
    const warm = await page.evaluate(() => window.__voxkeraTerrain.reset('mixed', 32, 417));
    assert.equal(warm.mesher.backend, backend);
    session = await page.context().newCDPSession(page);
    const events = [];
    session.on('Tracing.dataCollected', ({ value }) => {
      for (const event of value) {
        if (event.ph === 'X' && (event.name === 'MinorGC' || event.name === 'MajorGC')) {
          events.push({ type: event.name, pid: event.pid, tid: event.tid, durationMs: event.dur / 1000 });
        }
      }
    });
    await session.send('Tracing.start', { categories: 'devtools.timeline', transferMode: 'ReportEvents' });
    await page.evaluate(() => window.__voxkeraTerrain.brush(20));
    const ended = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('GC trace did not finish')), 15_000);
      session.once('Tracing.tracingComplete', event => { clearTimeout(timeout); resolve(event); });
    });
    await session.send('Tracing.end');
    const result = await ended;
    assert.ok(!result.dataLossOccurred, 'GC trace data lost');
    return { strokes: 20, count: events.length, totalMs: events.reduce((n, event) => n + event.durationMs, 0), events };
  } finally {
    try { await session?.detach(); }
    finally { await page.context().close(); }
  }
}

export async function replayMeshingComparison(browser, origin, block, settings, sample, record, output) {
  const bufferModes = ['transfer', 'transfer-packed', 'transfer-exact', 'transfer-grow', 'transfer-scratch'];
  const offset = (block - 1) % bufferModes.length;
  const rotation = block <= bufferModes.length ? bufferModes : [...bufferModes].reverse();
  const order = settings.compareBuffers ? [...rotation.slice(offset), ...rotation.slice(0, offset)]
    : orders[(block - 1) % orders.length].map(mode => settings.compareScheduler ?
      ({ scalar: 'scalar', transfer: 'transfer-exact', 'scalar-sliced': 'auto' })[mode] : mode);
  const modes = {};
  for (const backend of order) {
    const local = new Map();
    const track = (name, value) => {
      sample(`${backend}.${name}`, value);
      if (!/\.(readyRenderMs|inputToFrameMs|maxFrameGapMs|frameIntervalMs|coldStartupMs|rendererPrivateBytes|residentPeakBytes)$/.test(name)) return;
      if (!local.has(name)) local.set(name, []);
      local.get(name).push(value);
    };
    const result = await replayTerrain(browser, origin, block, settings, track, row => record({ backend, ...row }), output, backend);
    modes[backend] = { ...result, timings: Object.fromEntries([...local].map(([key, values]) => [key, summarize(values)])) };
    console.log(`Terrain comparison block ${block}: ${backend} passed exact mesh checks`);
  }
  const fallback = settings.smoke && block === 1 ? await checkFallback(browser, origin) : undefined;
  const recovery = settings.compareScheduler && block === 1 ? await checkSchedulerRecovery(browser, origin) : undefined;
  if (recovery) record({ operation: 'recovery', block, ...recovery });
  if (settings.smoke && settings.compareBuffers && block === 1) await checkIndexWidths(browser, origin);
  let gc;
  if (settings.compareBuffers && !settings.smoke && block === settings.blocks) {
    gc = {};
    for (const backend of bufferModes) {
      gc[backend] = await gcControl(browser, origin, backend, settings.workers);
      record({ operation: 'gc-control', block, backend, ...gc[backend] });
    }
  }
  return { block, order, modes, fallback, gc, recovery };
}

const incrementalGoldens = new Map();

function incrementalScenarios(fixture, side) {
  if (fixture === 'solid') return [{
    name: 'remerge', aim: [side * .5, side * .5], commands: index =>
      [{ points: [[5, side - 1, 6]], material: [0, 1, 3, 1, 0, 1][index] }],
  }];
  const y = side >> 1;
  return [
    { name: 'local', aim: [12, 14], commands: index => [{ points: [[11 + index % 2, y + index % 3 - 1, 13]] }] },
    { name: 'seam', aim: [side, side], commands: index => [{
      points: [[side - 1, y + index % 3 - 1, side - 1], [side, y + index % 3 - 1, side - 1], [side - 1, y, side]],
    }] },
    { name: 'burst', aim: [side, side], commands: index => [
      { points: [[side - 1, y, side - 1], [side, y, side]], material: index % 2 ? 3 : 0 },
      { points: [[side - 1, y + 1, side - 1], [side, y + 1, side]] },
      { points: [[side + 1, y, side - 1], [side * 2 + 5, y, 7]] },
      { points: [[side - 1, y, side - 1], [side, y, side]], material: index % 2 ? 1 : 2 },
    ] },
  ];
}

async function incrementalGolden(page, output, label, mode, record) {
  const screenshot = await page.locator('#terrain').screenshot();
  const sha256 = createHash('sha256').update(screenshot).digest('hex');
  if (mode === 'full') {
    incrementalGoldens.set(label, screenshot);
    writeFileSync(path.join(output, `golden-${label}.png`), screenshot);
  }
  const reference = incrementalGoldens.get(label);
  const identical = reference.equals(screenshot);
  let pixelDelta;
  if (mode === 'brick' && !identical) {
    pixelDelta = await page.evaluate(async images => {
      async function rgba(base64) {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        bitmap.close();
        return data;
      }
      const [a, b] = await Promise.all(images.map(rgba));
      let changed = 0, aboveTwo = 0, max = 0;
      for (let i = 0; i < a.length; i += 4) {
        const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
          Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
        if (delta) changed++;
        if (delta > 2) aboveTwo++;
        max = Math.max(max, delta);
      }
      return { changed, aboveTwo, max, total: a.length / 4 };
    }, [reference.toString('base64'), screenshot.toString('base64')]);
    assert.ok(pixelDelta.aboveTwo / pixelDelta.total < .002, `Brick image diverged in ${label}: ${JSON.stringify(pixelDelta)}`);
    writeFileSync(path.join(output, `brick-${label}.png`), screenshot);
  } else {
    assert.ok(identical, `Different pixels in ${label} for ${mode}`);
  }
  record({ operation: 'golden', label, sha256, identical, pixelDelta });
}

async function replayIncremental(browser, origin, block, mode, settings, sample, record, output) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const url = new URL(origin);
    url.search = new URLSearchParams({ 'terrain-benchmark': '1', 'terrain-diagnostics': '1',
      'mesh-update': mode, 'mesh-backend': settings.backend, 'mesh-workers': String(settings.workers) });
    await page.exposeBinding('__voxkeraTerrainDriveInput', ({ page }) => page.keyboard.press('KeyD'));
    await page.goto(url.href);
    await page.waitForFunction(() => window.__voxkeraTerrain);
    const timeOrigin = await page.evaluate(() => window.__voxkeraTerrain.timeOrigin);
    const write = row => record({ mode, block, timeOrigin, ...row });
    const work = [];
    let bytes = 0;
    function measure(label, attempt) {
      measureBuild(label, attempt, sample);
      if (attempt.chunks.length) measureDiagnostics(label, attempt, sample);
      const uploadBytes = attempt.chunks.reduce((sum, chunk) => sum + chunk.outputBytes, 0);
      bytes += uploadBytes;
      sample(`${label}.uploadBytes`, uploadBytes);
      sample(`${label}.jobs`, attempt.chunks.length);
      sample(`${label}.generatedQuads`, attempt.chunks.reduce((sum, chunk) => sum + chunk.generatedQuads, 0));
      sample(`${label}.uploadedQuads`, attempt.chunks.reduce((sum, chunk) => sum + chunk.quads, 0));
      sample(`${label}.mergeMs`, attempt.chunks.reduce((sum, chunk) => sum + chunk.mergeMs, 0));
      sample(`${label}.residentMeshes`, attempt.resources.meshes);
      work.push({ label, start: attempt.startedAt, end: attempt.rendered.start });
    }
    async function audit(label) {
      const { meshHashes, quads, resources, ...surface } = await page.evaluate(() => window.__voxkeraTerrain.inspect());
      certify(`incremental-surface.${label}`, surface);
      if (mode !== 'brick') certify(`incremental-mesh.${label}`, { meshHashes, quads });
      write({ operation: 'audit', label, ...surface, meshHashes, quads, resources });
    }
    for (const { fixture, side } of settings.terrainCases) {
      const name = `${fixture}-${side}`;
      const start = await page.evaluate(({ fixture, side, seed }) => window.__voxkeraTerrain.reset(fixture, side, seed),
        { fixture, side, seed: settings.seed });
      assert.equal(start.updateMode, mode);
      assert.equal(start.mesher.backend, settings.backend);
      measure(`${name}.initial`, start);
      write({ operation: 'initial', label: name, ...start });
      await audit(`${name}-initial`);
      for (const { name: scenario, aim, commands } of incrementalScenarios(fixture, side)) {
        const label = `${name}.brush-${scenario}`;
        await page.evaluate(([x, z]) => window.__voxkeraTerrain.aim(x, z), aim);
        let batches = await page.evaluate(() => window.__voxkeraTerrain.updateStatus().batches);
        for (let index = 0; index < settings.brushSteps; index++) {
          const edit = await page.evaluate(commands => window.__voxkeraTerrain.edit(commands), commands(index));
          assert.ok(edit.edits.length > 0 && edit.input, `Edit and trusted input required in ${label}`);
          assert.equal(edit.scheduler.batches, ++batches, 'One scheduled batch per tick');
          assert.equal(edit.scheduler.discarded, 0);
          assert.ok(edit.chunks.every(chunk => chunk.epoch === edit.epoch));
          const regionSide = mode === 'brick' ? 8 : side;
          const affected = start.chunks.filter(chunk => edit.edits.some(({ x, y, z }) => [x, y, z].every((cell, axis) => {
            const origin = chunk.coordinate[axis] * regionSide;
            return cell >= origin - 1 && cell <= origin + regionSide;
          }))).map(chunk => chunk.chunk);
          assert.deepEqual(edit.dirty, affected, 'Dirty regions must match sampled three-dimensional halos');
          if (mode === 'full') assert.equal(edit.chunks.length, start.chunks.length);
          else assert.deepEqual(edit.chunks.map(chunk => chunk.chunk), edit.dirty);
          if (mode === 'mask') assert.ok(edit.chunks.every(chunk => chunk.planes?.some(planes => planes.length)));
          if (scenario === 'burst') assert.ok(edit.scheduler.coalesced > 0);
          measure(label, edit);
          write({ operation: 'brush', label, ...edit });
          if (settings.smoke) await audit(`${label}-${index + 1}`);
        }
        await audit(label);
      }
      if (block === 1) {
        await page.evaluate((side) => window.__voxkeraTerrain.aim(side - .5, side - .5), side);
        await incrementalGolden(page, output, name, mode, write);
      }
    }
    const telemetry = await page.evaluate(() => window.__voxkeraTerrain.telemetry(true));
    assert.ok(telemetry.frames.some(frame => frame.drawCalls > 0), 'No draw calls measured');
    const gpu = measureTelemetry(telemetry, bytes, work, sample);
    write({ operation: 'diagnostics', gpu, ...telemetry });
    if (settings.smoke) {
      const race = await page.evaluate(() => window.__voxkeraTerrain.race(
        { points: [[15, 15, 15]] }, { points: [[15, 15, 15]] },
      ));
      assert.ok(race.scheduler.discarded > 0, 'Actual worker result was never superseded');
      assert.ok(race.chunks.length && race.chunks.every(chunk => chunk.epoch === race.epoch));
      write({ operation: 'race', ...race });
      await audit('race');
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(await page.evaluate(() => window.__voxkeraTerrain.clear()), { meshes: 0, geometries: 0 });
  } finally {
    await context.close();
  }
}

export async function replayIncrementalComparison(browser, origin, block, settings, sample, record, output) {
  const modes = {}, order = ['full', 'chunk', 'brick', 'mask'];
  const offset = (block - 1) % order.length;
  if (block > order.length) order.reverse();
  order.push(...order.splice(0, offset));
  for (const mode of order) {
    const local = new Map();
    const track = (name, value) => {
      sample(`${mode}.${name}`, value);
      if (!/\.(readyRenderMs|inputToFrameMs|maxFrameGapMs|drawCalls|uploadBytes|jobs|generatedQuads|residentMeshes)$/.test(name)) return;
      if (!local.has(name)) local.set(name, []);
      local.get(name).push(value);
    };
    await replayIncremental(browser, origin, block, mode, settings, track, record, output);
    modes[mode] = { timings: Object.fromEntries([...local].map(([key, values]) => [key, summarize(values)])) };
    console.log(`Terrain incremental block ${block}: ${mode} passed surface and render checks`);
  }
  return { block, order, modes };
}

export function summarizeMeshingComparisons(blocks, baseline) {
  const keys = Object.keys(blocks[0].modes[baseline].timings)
    .filter(key => key.includes('.brush') || key.startsWith('batch-') || key.startsWith('memory.'));
  const candidates = Object.keys(blocks[0].modes).filter(mode => mode !== baseline);
  return Object.fromEntries(candidates.map(backend => [backend, Object.fromEntries(keys.map(key => {
    const field = key.endsWith('.readyRenderMs') ? 'p50' : 'p95';
    const matched = blocks.map(block => [block.modes[baseline].timings[key]?.[field], block.modes[backend].timings[key]?.[field]])
      .filter(([scalar, candidate]) => scalar > 0 && candidate > 0);
    const ratios = matched.map(([scalar, candidate]) => scalar / candidate).sort((a, b) => a - b);
    const wins = ratios.filter(ratio => ratio > 1).length;
    const medianSpeedup = quantile(ratios, .5);
    return [key, { statistic: field, n: ratios.length, wins, medianSpeedup, minSpeedup: ratios[0], maxSpeedup: ratios.at(-1),
      practicalWin: ratios.length === 7 && wins >= 6 && medianSpeedup >= 1.10 }];
  }))]));
}
