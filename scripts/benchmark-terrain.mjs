import assert from 'node:assert/strict';
import path from 'node:path';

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

export async function replayTerrain(browser, origin, block, settings, sample, record, output) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure().errorText}`));
    await page.goto(`${origin}/?terrain-benchmark=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__voxkeraTerrain !== undefined);
    const timeOrigin = await page.evaluate(() => window.__voxkeraTerrain.timeOrigin);
    const write = event => record({ block, timeOrigin, ...event });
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
      write({ operation: 'initial', ...start, audit: before });
      const stats = { ...settingsCase, ...before };

      if (fixture === 'mixed') {
        if (block === 1 && side === 16) await page.screenshot({ path: path.join(output, 'terrain-mixed.png') });
        const average = {};
        for (const motion of motions) {
          const steps = settings.motionSteps[motion];
          const tour = await page.evaluate(({ motion, steps }) => window.__voxkeraTerrain.move(motion, steps), { motion, steps });
          average[motion] = measureMotion(tour, steps, active, side, `${name}.${motion}`, sample);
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
          measureBuild(`${name}.brush`, edit, sample);
          write({ operation: 'brush', fixture, side, ...edit });
        }
        const after = await page.evaluate(() => window.__voxkeraTerrain.inspect());
        assert.notEqual(after.contentHash, before.contentHash);
        assert.equal(after.epoch, settings.brushSteps);
        audited(`${name}.edited`, after);
        stats.afterBrush = after;
        write({ operation: 'audit-after-brush', fixture, side, ...after });
      }

      const disposed = await page.evaluate(() => window.__voxkeraTerrain.clear());
      assert.deepEqual(disposed, { meshes: 0, geometries: 0 });
      assert.deepEqual(errors, []);
      write({ operation: 'dispose', fixture, side, ...disposed });
      cases.push(stats);
    }
    return { block, cases };
  } finally {
    await context.close();
  }
}
