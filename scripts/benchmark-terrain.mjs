import assert from 'node:assert/strict';
import path from 'node:path';
import { createBrowserMemoryProbe } from './browser-memory.mjs';

const expectedChunks = Array.from({ length: 8 }, (_, id) => id);
const motions = ['walk', 'sprint', 'teleport', 'oscillate'];
const certified = new Map();
const distance = (a, b) => Math.hypot(...a.map((value, dimension) => value - b[dimension]));

function checkRender(rendered, activeChunks) {
  assert.ok(rendered.end >= rendered.start);
  assert.ok(rendered.intervalMs > 0, 'Missing interval between terrain frames');
  assert.equal(new Set(rendered.visible).size, rendered.visible.length);
  for (const id of rendered.visible) assert.ok(activeChunks.includes(id), 'Rendered a chunk without a published mesh');
}

function measureBuild(name, attempt, sample) {
  assert.ok(attempt.rendered.start >= attempt.acceptedAt && attempt.acceptedAt >= attempt.startedAt);
  const stages = { prepareMs: 0, meshMs: 0, clipMs: 0, submitMs: 0 };
  for (const chunk of attempt.chunks) {
    assert.ok(chunk.startedAt >= attempt.startedAt && chunk.submittedAt <= attempt.acceptedAt);
    assert.equal(chunk.triangles, chunk.quads * 2);
    assert.equal(chunk.outputBytes === 0, chunk.quads === 0);
    for (const [phase, value] of Object.entries({
      prepareMs: chunk.preparedAt - chunk.startedAt,
      meshMs: chunk.meshedAt - chunk.preparedAt,
      clipMs: chunk.clippedAt - chunk.meshedAt,
      submitMs: chunk.submittedAt - chunk.clippedAt,
    })) {
      assert.ok(value >= 0);
      stages[phase] += value;
    }
  }
  sample(`${name}.acceptedMs`, attempt.acceptedAt - attempt.startedAt);
  sample(`${name}.readyRenderMs`, attempt.rendered.end - attempt.startedAt);
  sample(`${name}.frameIntervalMs`, attempt.rendered.intervalMs);
  for (const [stage, value] of Object.entries(stages)) sample(`${name}.${stage}`, value);
}

function audited(label, audit) {
  assert.match(audit.contentHash, /^[a-f\d]{64}$/);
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

export async function replayTerrain(browser, origin, block, settings, sample, record, output) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  let memory;
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure().errorText}`));
    await page.goto(`${origin}/?terrain-benchmark=1${settings.diagnostics ? '&terrain-diagnostics=1' : ''}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__voxkeraTerrain !== undefined);
    const timeOrigin = await page.evaluate(() => window.__voxkeraTerrain.timeOrigin);
    const write = event => record({ block, timeOrigin, ...event });
    const work = [], memorySamples = [];
    let expectedBytes = 0;
    const inputDuringBuild = { total: 0, queued: 0 };
    const snapshot = async label => {
      if (!memory) return;
      const terrain = await page.evaluate(() => window.__voxkeraTerrain.memoryState());
      const result = { label, terrain, ...(await memory.snapshot()) };
      memorySamples.push(result);
      write({ operation: 'memory', ...result });
    };
    if (settings.diagnostics) {
      await page.exposeBinding('__voxkeraTerrainDriveInput', ({ page }) => page.keyboard.press('KeyD'));
      memory = await createBrowserMemoryProbe(browser, page);
      await snapshot('start');
    }
    const capture = (label, attempt) => {
      if (!settings.diagnostics) return;
      expectedBytes += attempt.chunks.reduce((total, chunk) => total + chunk.outputBytes, 0);
      work.push({ label, start: attempt.startedAt, end: attempt.rendered.start });
      measureDiagnostics(label, attempt, sample);
    };
    const cases = [];
    for (const settingsCase of settings.terrainCases) {
      const { side, fixture } = settingsCase;
      const name = `${fixture}-${side}`;
      const start = await page.evaluate(({ fixture, side, seed }) => window.__voxkeraTerrain.reset(fixture, side, seed),
        { fixture, side, seed: settings.seed });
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
        if (block === 1 && side === 16) await page.screenshot({ path: path.join(output, 'terrain-mixed.png') });
        const average = {};
        for (const motion of motions) {
          const steps = settings.motionSteps[motion];
          const tour = await page.evaluate(({ motion, steps }) => window.__voxkeraTerrain.move(motion, steps), { motion, steps });
          average[motion] = measureMotion(tour, steps, active, side, `${name}.${motion}`, sample);
          if (settings.diagnostics) work.push({ label: `${name}.${motion}`, start: tour.startedAt, end: tour.frames.at(-1).start });
          write({ operation: 'motion', fixture, side, ...tour });
        }
        assert.ok(average.sprint > average.walk, 'The sprint did not move farther per frame');
        const edits = await page.evaluate(({ steps, verify }) => window.__voxkeraTerrain.brush(steps, verify),
          { steps: settings.brushSteps, verify: settings.checkEachEdit });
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
          write({ operation: 'brush', fixture, side, ...edit });
        }
        const after = await page.evaluate(() => window.__voxkeraTerrain.inspect());
        assert.notEqual(after.contentHash, before.contentHash);
        assert.equal(after.epoch, settings.brushSteps);
        audited(`${name}.edited`, after);
        stats.afterBrush = after;
        write({ operation: 'audit-after-brush', fixture, side, ...after });
        await snapshot(`${name}-edited`);
      }

      const disposed = await page.evaluate(() => window.__voxkeraTerrain.clear());
      assert.deepEqual(disposed, { meshes: 0, geometries: 0 });
      assert.deepEqual(errors, []);
      write({ operation: 'dispose', fixture, side, ...disposed });
      cases.push(stats);
    }
    if (!settings.diagnostics) return { block, cases };
    await snapshot('cleared');
    assert.deepEqual(memorySamples.at(-1).terrain, { meshes: 0, geometries: 0, geometryBytes: 0 });
    const telemetry = await page.evaluate(() => window.__voxkeraTerrain.telemetry(true));
    const gpu = measureTelemetry(telemetry, expectedBytes, work, sample);
    assert.ok(telemetry.frames.some(frame => frame.drawCalls > 0));
    write({ operation: 'diagnostics', ...telemetry, expectedBytes, inputDuringBuild });
    return { block, cases, diagnostic: { memory: memorySamples, gpu, inputDuringBuild, expectedBytes } };
  } finally {
    try { await memory?.close(); }
    finally { await context.close(); }
  }
}
