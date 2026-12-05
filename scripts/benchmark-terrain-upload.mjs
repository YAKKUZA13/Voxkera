import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const modes = [
  { key: 'rebuild', upload: 'rebuild', kib: 8192 },
  { key: 'ranges', upload: 'ranges', kib: 8192 },
  { key: 'ranges-budgeted', upload: 'ranges', kib: 128 },
];
const burst = index => Array.from({ length: 8 }, (_, chunk) =>
  [(chunk % 4) * 32 + 11 + index % 4, 14 + index % 3, Math.floor(chunk / 4) * 32 + 13 + index % 5]);
const cases = [
  { name: 'paint-16', fixture: 'solid', side: 16, aim: [8, 8],
    commands: index => [{ points: [[5, 15, 6]], material: [3, 2, 1][index % 3] }] },
  { name: 'seam-32', fixture: 'mixed', side: 32, aim: [31.5, 31.5], commands: index => [{ points: [
    [31, 14 + index % 4, 31], [32, 14 + index % 4, 31], [31, 14 + index % 4, 32],
  ] }] },
  { name: 'burst-32', fixture: 'mixed', side: 32, aim: [63.5, 31.5],
    commands: index => [{ points: burst(index) }, { points: burst(index + 1), material: 3 }] },
];

// Installed before Babylon loads. Exclude uniform and other non-geometry buffers from these counters.
function installUploadProbe() {
  const prototype = WebGL2RenderingContext.prototype;
  const geometry = new WeakSet();
  const contexts = new WeakMap();
  const counts = { bufferDataBytes: 0, bufferSubDataBytes: 0, bufferDataCalls: 0, bufferSubDataCalls: 0,
    gpuBuffersCreated: 0, gpuBuffersDeleted: 0 };
  const bufferData = prototype.bufferData;
  const bufferSubData = prototype.bufferSubData;
  const deleteBuffer = prototype.deleteBuffer;
  const bindBuffer = prototype.bindBuffer;
  const bindVertexArray = prototype.bindVertexArray;
  function state(gl) {
    let active = contexts.get(gl);
    if (!active) {
      active = { bindings: new Map(), vertexArrays: new WeakMap(), vao: null };
      contexts.set(gl, active);
    }
    return active;
  }
  function geometryBinding(gl, target) {
    const active = state(gl);
    if (target === gl.ELEMENT_ARRAY_BUFFER && active.vao) return active.vertexArrays.get(active.vao);
    if ([gl.ARRAY_BUFFER, gl.ELEMENT_ARRAY_BUFFER, gl.COPY_WRITE_BUFFER].includes(target)) return active.bindings.get(target);
  }
  prototype.bindBuffer = function (target, buffer) {
    const active = state(this);
    if (target === this.ELEMENT_ARRAY_BUFFER && active.vao) active.vertexArrays.set(active.vao, buffer);
    else active.bindings.set(target, buffer);
    return bindBuffer.call(this, target, buffer);
  };
  prototype.bindVertexArray = function (vao) {
    state(this).vao = vao;
    return bindVertexArray.call(this, vao);
  };
  function bytes(data, offset = 0, length) {
    if (typeof data === 'number' || !data) return 0;
    const width = data.BYTES_PER_ELEMENT ?? 1;
    return length ? length * width : data.byteLength - offset * width;
  }
  prototype.bufferData = function (...args) {
    const buffer = geometryBinding(this, args[0]);
    if (buffer) {
      if (!geometry.has(buffer)) { geometry.add(buffer); counts.gpuBuffersCreated++; }
      counts.bufferDataCalls++;
      counts.bufferDataBytes += bytes(args[1], args[3], args[4]);
    }
    return bufferData.apply(this, args);
  };
  prototype.bufferSubData = function (...args) {
    const buffer = geometryBinding(this, args[0]);
    if (buffer && geometry.has(buffer)) {
      counts.bufferSubDataCalls++;
      counts.bufferSubDataBytes += bytes(args[2], args[3], args[4]);
    }
    return bufferSubData.apply(this, args);
  };
  prototype.deleteBuffer = function (buffer) {
    if (buffer && geometry.delete(buffer)) counts.gpuBuffersDeleted++;
    return deleteBuffer.call(this, buffer);
  };
  window.__terrainUploadProbe = { snapshot: () => ({ ...counts }) };
}

const summary = values => {
  const sorted = values.toSorted((a, b) => a - b);
  const rank = q => sorted[Math.ceil(sorted.length * q) - 1];
  return { n: sorted.length, p50: rank(.5), p95: rank(.95), p99: rank(.99), max: sorted.at(-1) };
};
async function replay(browser, origin, mode, block, settings, sample, record, reference, output) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(installUploadProbe);
    await page.exposeBinding('__voxkeraTerrainDriveInput', ({ page }) => page.keyboard.press('KeyD'));
    const url = new URL(origin);
    url.search = new URLSearchParams({ 'terrain-benchmark': '1', 'terrain-diagnostics': '1', 'mesh-backend': 'transfer-exact',
      'mesh-workers': String(settings.workers), 'mesh-upload': mode.upload, 'upload-kib': String(mode.kib) });
    await page.goto(url.href);
    await page.waitForFunction(() => window.__voxkeraTerrain);
    const write = row => record({ mode: mode.key, block, ...row });
    const local = new Map();
    const track = (name, value) => {
      assert.ok(Number.isFinite(value) && value >= 0, name);
      sample(`${mode.key}.${name}`, value);
      if (!local.has(name)) local.set(name, []);
      local.get(name).push(value);
    };
    for (const { name, fixture, side, aim, commands } of cases) {
      const start = await page.evaluate(({ fixture, side, seed }) => window.__voxkeraTerrain.reset(fixture, side, seed),
        { fixture, side, seed: settings.seed });
      assert.equal(start.mesher.backend, 'transfer-exact');
      assert.equal(start.mesher.workers, settings.workers);
      await page.evaluate(aim => window.__voxkeraTerrain.aim(...aim), aim);
      assert.equal(await page.evaluate(() => window.__voxkeraTerrain.uploadStatus().mode), mode.upload);
      if (block === 1) await page.evaluate(() => window.__voxkeraTerrain.verifyGpu());
      for (let step = 0; step < settings.brushSteps; step++) {
        const { edit, gl, frames, before, after } = await page.evaluate(async commands => {
          const terrain = window.__voxkeraTerrain;
          const probe = window.__terrainUploadProbe;
          await terrain.telemetry();
          const before = terrain.uploadStatus();
          const earlier = probe.snapshot();
          const edit = await terrain.edit(commands, true);
          const later = probe.snapshot();
          const { frames } = await terrain.telemetry();
          return { edit, gl: Object.fromEntries(Object.keys(earlier).map(key => [key, later[key] - earlier[key]])),
            frames: frames.filter(frame => frame.start >= edit.startedAt && frame.start <= edit.rendered.start),
            before, after: terrain.uploadStatus() };
        }, commands(step));
        const label = `${name}-${step + 1}`;
        assert.ok(edit.edits.length && edit.acceptedAt >= edit.startedAt, `Missing committed edit in ${label}`);
        if (edit.firstVisible) {
          assert.ok(edit.firstVisible.start >= edit.acceptedAt);
          assert.ok(edit.firstVisible.chunks.every(chunk => edit.dirty.includes(chunk)));
        }
        assert.ok(edit.chunks.every(chunk => chunk.epoch === edit.epoch));
        const hashes = { dirty: edit.dirty, meshes: edit.meshHashes };
        if (reference.has(label)) assert.deepEqual(hashes, reference.get(label), label);
        else reference.set(label, hashes);

        const calls = Object.fromEntries(['created', 'disposed', 'reused', 'dirtyWrites', 'oversized']
          .map(key => [key, after[key] - before[key]]));
        const bytes = edit.chunks.reduce((sum, chunk) => sum + chunk.outputBytes, 0);
        const frameBytes = frames.map(frame => frame.uploadBytes);
        assert.equal(gl.bufferDataBytes + gl.bufferSubDataBytes, bytes, `Unaccounted WebGL bytes in ${label}`);
        assert.equal(frameBytes.reduce((sum, count) => sum + count, 0), bytes, `Unaccounted frame bytes in ${label}`);
        assert.equal(gl.bufferSubDataCalls, calls.dirtyWrites);
        if (!calls.oversized) assert.ok(frameBytes.every(bytes => bytes <= after.budget.bytes));
        const maxUpload = Math.max(...frameBytes);
        const metrics = { firstVisibleMs: edit.firstVisible ? edit.firstVisible.end - edit.startedAt : null,
          readyMs: edit.rendered.end - edit.startedAt, inputMs: edit.input ? edit.input.renderedAt - edit.input.at : null,
          maxFrameGapMs: Math.max(...frames.map(frame => frame.intervalMs ?? 0)),
          bytes, maxUploadBytesPerFrame: maxUpload, uploadFrames: frameBytes.filter(Boolean).length,
          uploadCpuMs: edit.chunks.reduce((sum, chunk) => sum + chunk.uploadMs, 0), meshCreates: calls.created, meshDisposes: calls.disposed,
          gpuBufferCreates: gl.gpuBuffersCreated, gpuBufferDeletes: gl.gpuBuffersDeleted, reusedMeshes: calls.reused,
          bufferSubDataCalls: gl.bufferSubDataCalls, oversizedUploads: calls.oversized, residentBytes: after.residentBytes };
        for (const [metric, value] of Object.entries(metrics)) if (value !== null) track(`${name}.${metric}`, value);
        write({ operation: 'edit', label, metrics, gl, frames, ...edit });
        if (block === 1 && (step === 2 || step === settings.brushSteps - 1)) {
          await page.evaluate(async aim => {
            await window.__voxkeraTerrain.aim(...aim);
            window.__voxkeraTerrain.verifyGpu();
          }, aim);
          const pixels = await page.locator('#terrain').screenshot();
          const hash = createHash('sha256').update(pixels).digest('hex');
          const key = `${label}.pixels`;
          if (reference.has(key)) assert.equal(hash, reference.get(key), key);
          else {
            reference.set(key, hash);
            writeFileSync(path.join(output, `golden-${label}.png`), pixels);
          }
          write({ operation: 'golden', label, hash });
        }
      }
      assert.ok((local.get(`${name}.firstVisibleMs`)?.length ?? 0) >= Math.ceil(settings.brushSteps * .9),
        `Insufficient first draw telemetry in ${name}`);
    }
    if (settings.smoke && mode.key === 'ranges-budgeted') {
      const stress = Array.from({ length: 8 }, (_, chunk) => Array.from({ length: 16 }, (_, index) =>
        [(chunk % 4) * 32 + 4 + index, 14, Math.floor(chunk / 4) * 32 + 7 + index % 5])).flat();
      const race = await page.evaluate(async points => {
        const terrain = window.__voxkeraTerrain;
        return terrain.raceUpload({ points }, { points, material: 3 });
      }, stress);
      assert.ok(race.discardedMeshes > 0 && race.scheduler.discarded > 0);
      assert.ok(race.chunks.length > 0 && race.chunks.every(chunk => chunk.epoch === race.epoch));
      write({ operation: 'race', ...race });
    }
    if (settings.smoke && mode.upload === 'ranges') {
      const edges = await page.evaluate(async () => {
        const terrain = window.__voxkeraTerrain;
        const wide = await terrain.reset('checkerboard', 32, 417, 1);
        await terrain.edit([{ points: [[3, 5, 7]], material: 3 }]);
        await terrain.edit([{ points: [[4, 5, 7]], material: 2 }]);
        terrain.verifyGpu();
        await terrain.reset('empty', 16, 417, 1);
        const points = [[3, 3, 3]];
        await terrain.edit([{ points, material: 2 }]);
        await terrain.edit([{ points, material: 3 }]);
        const empty = await terrain.edit([{ points, material: 0 }]);
        return { width: wide.chunks[0].indexBytes, empty: empty.resources, upload: terrain.uploadStatus() };
      });
      assert.equal(edges.width, 4);
      assert.deepEqual(edges.empty, { meshes: 0, geometries: 0 });
      assert.equal(edges.upload.spares, 0);
      assert.equal(edges.upload.residentBytes, 0);
      write({ operation: 'edges', ...edges });
    }
    const cleanup = await page.evaluate(() => ({ resources: window.__voxkeraTerrain.clear(), upload: window.__voxkeraTerrain.uploadStatus() }));
    assert.deepEqual(cleanup.resources, { meshes: 0, geometries: 0 });
    assert.equal(cleanup.upload.residentBytes, 0);
    assert.equal(cleanup.upload.created, cleanup.upload.disposed);
    assert.deepEqual(errors, []);
    write({ operation: 'cleanup', ...cleanup });
    return { timings: Object.fromEntries([...local].map(([key, values]) => [key, summary(values)])) };
  } finally { await context.close(); }
}

export async function replayUploadComparison(browser, origin, block, settings, sample, record, output) {
  const offset = (block - 1) % modes.length;
  const rotated = [...modes.slice(offset), ...modes.slice(0, offset)];
  const order = Math.floor((block - 1) / modes.length) % 2 ? rotated.toReversed() : rotated;
  const results = {}, reference = new Map();
  for (const mode of order) {
    results[mode.key] = await replay(browser, origin, mode, block, settings, sample, record, reference, output);
    console.log(`Terrain upload block ${block}: ${mode.key} passed geometry and frame checks`);
  }
  return { block, order: order.map(mode => mode.key), modes: results };
}

export function summarizeUploadComparisons(blocks) {
  const metrics = ['firstVisibleMs', 'maxFrameGapMs', 'bytes', 'maxUploadBytesPerFrame', 'gpuBufferCreates'];
  return Object.fromEntries(modes.slice(1).map(({ key }) => [key, Object.fromEntries(cases.flatMap(({ name }) =>
    metrics.map(metric => {
      const statistic = metric === 'maxFrameGapMs' ? 'p99' : 'p50';
      const samples = blocks.map(block => {
        const field = `${name}.${metric}`;
        const base = block.modes.rebuild.timings[field][statistic];
        const candidate = block.modes[key].timings[field][statistic];
        return { base, candidate, delta: candidate - base };
      });
      const ratios = samples.flatMap(({ base, candidate }) => candidate > 0 ? [base / candidate] : []);
      const wins = samples.filter(sample => sample.delta < 0).length;
      const speedup = ratios.length ? summary(ratios).p50 : null;
      return [`${name}.${metric}`, { statistic, samples, wins, speedup,
        practicalWin: samples.length === 7 && wins >= 6 && (speedup === null || speedup >= 1.10) }];
    })))]));
}
