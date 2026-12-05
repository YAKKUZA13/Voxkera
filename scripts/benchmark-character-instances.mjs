import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { createBrowserMemoryProbe } from './browser-memory.mjs';
import { root, walk } from './lib.mjs';
import gate from './png-visual-gate.cjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, channel: { type: 'string' }, software: { type: 'boolean' }, output: { type: 'string' }, poses: { type: 'boolean' },
} });
const blocks = values.smoke ? 1 : 7, frameCount = values.smoke ? 12 : 42;
const task = values.poses ? 'V13' : 'V10';
const modes = values.poses ? ['instance', 'thin', 'thin-dirty', 'thin-visible'] : ['mesh', 'instance', 'thin'];
const poseModes = { instance: { backend: 'instance', updates: 'full' }, thin: { backend: 'thin', updates: 'full' },
  'thin-dirty': { backend: 'thin', updates: 'dirty' }, 'thin-visible': { backend: 'thin', updates: 'visible' } };
const viewport = { width: 1280, height: 800 };
const channel = values.channel ?? 'msedge';
const args = values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11'];
const character = path.join(root, 'examples', 'character');
const sources = {
  owl: readFileSync(path.join(root, 'examples/asset-game/public/assets/studio-owl.json'), 'utf8'),
  knight: readFileSync(path.join(character, 'dist/characters/black-gold-knight.json'), 'utf8'),
};
const fixtures = values.poses ? [
  { name: 'owl-1', source: 'owl', count: 1, cropped: false, workload: 'continuous' },
  { name: 'owl-64', source: 'owl', count: 64, cropped: false, workload: 'continuous' },
  { name: 'knight-16-sparse', source: 'knight', count: 16, cropped: false, workload: 'sparse' },
  { name: 'owl-64-pan', source: 'owl', count: 64, cropped: true, workload: 'pan' },
] : [
  { name: 'owl-1', source: 'owl', count: 1, cropped: false },
  { name: 'owl-64', source: 'owl', count: 64, cropped: false },
  { name: 'knight-16', source: 'knight', count: 16, cropped: false },
  { name: 'owl-64-cropped', source: 'owl', count: 64, cropped: true },
];
const destination = path.resolve(root, values.output ?? (values.poses ? 'artifacts/optimization/pose-buffers' : 'artifacts/optimization/character-instances'));
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, values.smoke ? 'smoke-' : 'run-'));
const write = (name, data) => writeFileSync(path.join(out, name), JSON.stringify(data, null, 2) + '\n');
const record = row => appendFileSync(path.join(out, 'samples.ndjson'), JSON.stringify(row) + '\n');
const sha = data => createHash('sha256').update(data).digest('hex');
const repo = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const files = repo('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
  'packages', 'examples', 'scripts', 'package.json', 'package-lock.json').split('\0').filter(Boolean).sort();
const provenance = {
  head: repo('rev-parse', 'HEAD'),
  sourceSha256: sha(files.map(file => `${file}\0${sha(readFileSync(path.join(root, file)))}\n`).join('')),
  build: Object.fromEntries(walk(path.join(character, 'dist')).map(file =>
    [path.relative(path.join(character, 'dist'), file).split(path.sep).join('/'), sha(readFileSync(file))])),
  sources: Object.fromEntries(Object.entries(sources).map(([name, text]) => [name, sha(text)])),
};

function installGpuCounters() {
  const states = new WeakMap();
  let live;
  const counters = () => ({ drawCalls: 0, instancedCalls: 0, submittedInstances: 0, submittedIndices: 0, uploadBytes: 0, bufferSubDataCalls: 0 });
  function state(gl) {
    if (gl.canvas.id !== 'canvas') return undefined;
    if (!states.has(gl)) {
      live = { buffers: new Map(), bindings: new Map(), elements: new WeakMap(), vao: null, counters: counters(), bytes: 0 };
      states.set(gl, live);
    }
    return states.get(gl);
  }
  function bound(gl, target) {
    return target === 34963 && gl.vao ? gl.elements.get(gl.vao) : gl.bindings.get(target);
  }
  function wrap(prototype, name, observe) {
    const raw = prototype[name];
    if (typeof raw !== 'function') return;
    prototype[name] = function (...args) {
      const result = raw.apply(this, args);
      const current = state(this);
      if (current) observe(current, args);
      return result;
    };
  }
  const bytes = (data, offset = 0, length = 0) => {
    const stride = data.BYTES_PER_ELEMENT ?? 1;
    return length ? length * stride : data.byteLength - offset * stride;
  };
  for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    wrap(prototype, 'bindVertexArray', (s, [vao]) => { s.vao = vao; });
    wrap(prototype, 'bindBuffer', (s, [target, buffer]) => {
      if (target === 34963 && s.vao) s.elements.set(s.vao, buffer);
      else s.bindings.set(target, buffer);
    });
    wrap(prototype, 'bufferData', (s, [target, data, , offset, length]) => {
      const buffer = bound(s, target);
      if (!buffer) return;
      const size = typeof data === 'number' ? data : data ? bytes(data, offset, length) : 0;
      s.bytes += size - (s.buffers.get(buffer) ?? 0);
      s.buffers.set(buffer, size);
      if (typeof data !== 'number') s.counters.uploadBytes += size;
    });
    wrap(prototype, 'bufferSubData', (s, [, , data, offset, length]) => {
      s.counters.uploadBytes += bytes(data, offset, length);
      s.counters.bufferSubDataCalls++;
    });
    wrap(prototype, 'deleteBuffer', (s, [buffer]) => {
      s.bytes -= s.buffers.get(buffer) ?? 0;
      s.buffers.delete(buffer);
    });
    for (const [command, index, instanceIndex] of [['drawElements', 1], ['drawArrays', 2],
      ['drawElementsInstanced', 1, 4], ['drawArraysInstanced', 2, 3]]) {
      wrap(prototype, command, (s, args) => {
        const instances = instanceIndex === undefined ? 1 : args[instanceIndex];
        s.counters.drawCalls++;
        if (instanceIndex !== undefined) s.counters.instancedCalls++;
        s.counters.submittedInstances += instances;
        s.counters.submittedIndices += args[index] * instances;
      });
    }
  }
  window.__instanceGl = {
    reset() { if (live) live.counters = counters(); },
    read() { return { ...(live?.counters ?? counters()), residentBytes: live?.bytes ?? 0 }; },
  };
}

const server = await preview({ root: character, configFile: false, logLevel: 'silent',
  preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}/?instance-benchmark=1`;
const launch = () => chromium.launch({ channel, headless: true, args });
async function inPage(browser, visit) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(installGpuCounters);
    await page.exposeBinding('__instanceInput', ({ page }) => page.keyboard.press('KeyD'));
    await page.goto(url);
    await page.waitForFunction(() => window.__voxkeraInstances);
    const value = await visit(page);
    assert.deepEqual(errors, []);
    return value;
  } finally { await context.close(); }
}

const refs = new Map(), checks = [];
function correctness(fixture, result) {
  const { mode, proof } = result;
  const baseline = mode === modes[0];
  if (fixture.count > 1) assert.notDeepEqual(proof.materialCohorts[0], proof.materialCohorts[1]);
  const frames = result.correctness.map(({ png, ...entry }, i) => {
    const binary = Buffer.from(png, 'base64');
    const capture = gate.decodePng(binary);
    assert.ok(entry.maxMatrixError < .00004, JSON.stringify({ fixture, mode, pose: entry.seconds, error: entry.maxMatrixError }));
    if (values.poses) {
      assert.deepEqual(entry.picks.map(pick => pick.index), entry.visible);
      assert.ok(entry.picks.length > 0 && entry.picks.every(({ index, rays }) => rays.some(Boolean)
        && rays.every(hit => !hit || hit.actor === index)));
      assert.equal(entry.gpuSlots, result.stats.thinSlots);
      if ((mode === 'thin-dirty' || mode === 'thin-visible') && i === 3) assert.equal(entry.matrixBytes, 0);
    } else {
      assert.ok(entry.picks.filter(Boolean).length >= fixture.count);
      assert.ok(entry.picks.every((hit, index) => !hit || hit.actor === Math.floor(index / 3)));
    }
    if (baseline) writeFileSync(path.join(out, `${fixture.name}-pose-${i}.png`), binary);
    return { ...entry, pngSha256: sha(binary), capture };
  });
  if (baseline) refs.set(fixture.name, { proof, frames });
  const reference = refs.get(fixture.name);
  assert.deepEqual(proof, reference.proof);
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i], expected = reference.frames[i];
    if (values.poses) {
      assert.deepEqual(frame.visible, expected.visible);
      assert.deepEqual(frame.reentered, expected.reentered);
    }
    const actualPicks = values.poses ? frame.picks.flatMap(pick => pick.rays) : frame.picks;
    const expectedPicks = values.poses ? expected.picks.flatMap(pick => pick.rays) : expected.picks;
    assert.equal(actualPicks.length, expectedPicks.length);
    for (let j = 0; j < actualPicks.length; j++) {
      const actual = actualPicks[j], original = expectedPicks[j];
      assert.equal(actual?.actor, original?.actor, `pick actor ${fixture.name} ${mode} ${i} ${j}`);
      assert.equal(actual?.part, original?.part, `pick part ${fixture.name} ${mode} ${i} ${j}`);
      if (actual) assert.ok(Math.abs(actual.distance - original.distance) < .0001,
        JSON.stringify({ fixture: fixture.name, mode, pose: frame.seconds, ray: j, actual, original }));
    }
    const { width, height, channels, pixels } = frame.capture;
    assert.equal(expected.capture.pixels.length, pixels.length);
    const baselinePixels = expected.capture.pixels;
    const contrast = (pixels, a, b) => Math.max(...[0, 1, 2].map(channel => Math.abs(pixels[a + channel] - pixels[b + channel])));
    let significant = 0, interior = 0, difference = 0;
    for (let pixel = 0; pixel < pixels.length; pixel += channels) {
      let delta = 0;
      for (let c = 0; c < 3; c++) delta = Math.max(delta, Math.abs(pixels[pixel + c] - baselinePixels[pixel + c]));
      difference += delta;
      if (delta <= 6) continue;
      significant++;
      const neighbours = [pixel - channels, pixel + channels, pixel - width * channels, pixel + width * channels];
      if (neighbours.every(index => index >= 0 && index < pixels.length &&
          contrast(pixels, pixel, index) <= 8 && contrast(baselinePixels, pixel, index) <= 8)) interior++;
    }
    const score = { changedFraction: significant / (width * height), interiorFraction: interior / (width * height),
      meanPixelDelta: difference / (width * height) };
    const match = score.changedFraction < .012 && score.interiorFraction < .0015 && score.meanPixelDelta < .45;
    if (!match || (fixture.name === 'owl-64' && i === 1)) {
      writeFileSync(path.join(out, `${fixture.name}-${mode}-debug-${i}.png`), Buffer.from(result.correctness[i].png, 'base64'));
    }
    assert.ok(match, JSON.stringify({ fixture: fixture.name, mode, i, score }));
    const { capture: _, ...proof } = frame;
    checks.push({ suite: fixture.name, mode, ...proof, ...score });
  }
  if (values.poses && fixture.workload === 'pan' && mode === 'thin-visible') {
    assert.ok(frames.some(frame => frame.skippedActors > 0));
    assert.ok(frames[2].reentered.length && frames[2].updatedSlots > 0);
  }
  result.correctness = [];
}

async function bench(page, fixture, mode, verify) {
  const route = values.poses ? poseModes[mode] : undefined;
  const result = await page.evaluate(({ source, fixture, backend, frameCount, verify, experiment }) =>
    window.__voxkeraInstances.run(source, fixture.count, backend, fixture.cropped, frameCount, verify, experiment),
  { source: sources[fixture.source], fixture, backend: route?.backend ?? mode, frameCount, verify,
    experiment: route && { updates: route.updates, workload: fixture.workload } });
  result.mode = mode;
  assert.equal(result.samples.length, frameCount);
  assert.equal(result.inputs.length, 3);
  assert.ok(result.inputs.every(event => event.renderedAt >= event.finishedAt));
  if (values.poses) {
    assert.ok(result.inputs.every(event => event.hit));
    assert.ok(result.samples.every(frame => frame.uploadBytes >= frame.matrixBytes && frame.bufferSubDataCalls >= frame.uploadCalls));
  }
  assert.ok(result.samples.every(frame => frame.drawCalls > 0));
  assert.ok(result.samples.every(frame => mode === 'mesh' ? frame.instancedCalls === 0 : frame.instancedCalls === frame.drawCalls));
  if (verify) correctness(fixture, result);
  return result;
}

function describe(values) {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const percentile = rank => sorted[Math.ceil(sorted.length * rank) - 1];
  return sorted.length ? { n: sorted.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: sorted.at(-1) } : { n: 0 };
}

function summarize(results) {
  const keys = ['sceneMs', 'intervalMs', 'poseMs', 'applyMs', 'drawCalls', 'submittedIndices', 'uploadBytes', 'residentBytes'];
  if (values.poses) keys.push('bufferSubDataCalls', 'updatedSlots', 'skippedActors', 'skippedSlots', 'uploadCalls', 'matrixBytes');
  return Object.fromEntries(fixtures.map(({ name }) => [name, Object.fromEntries(modes.map(mode => {
    const rows = results.filter(result => result.suite === name && result.mode === mode);
    const frames = rows.flatMap(row => row.samples);
    const metrics = Object.fromEntries(keys.map(key => [key, describe(frames.map(frame => frame[key]).filter(value => key !== 'intervalMs' || value > 0))]));
    return [mode, { ...metrics, setupMs: describe(rows.map(row => row.setupMs)), firstDrawMs: describe(rows.map(row => row.firstDrawMs)),
      inputMs: describe(rows.flatMap(row => row.inputs.map(input => input.renderedAt - input.at))),
      pickingMs: describe(rows.flatMap(row => row.inputs.map(input => input.finishedAt - input.handledAt))),
      gpuMs: describe(rows.flatMap(row => row.gpu.samples.map(sample => sample.gpuMs))),
      longTasks: rows.reduce((count, row) => count + row.longTasks.length, 0), stats: rows[0].stats }];
  }))]));
}

function clearCheck(before, after) {
  for (const key of ['meshes', 'geometries', 'materials', 'multiMaterials', 'nodes']) assert.equal(after[key], before[key], `Leak in ${key}`);
  assert.equal(after.glBytes, before.glBytes, 'GPU buffer leak');
}

let browser;
try {
  browser = await launch();
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  await cdp.detach();
  const environment = { browser: browser.version(), channel, cpu: os.cpus()[0].model.trim(), os: os.version(), viewport,
    renderer: gpu.auxAttributes?.glRenderer, node: process.version };
  const rows = [];
  for (let block = 0; block < blocks; block++) {
    const shift = block % modes.length;
    const order = [...modes.slice(shift), ...modes.slice(0, shift)];
    for (const mode of block < modes.length || block % 2 === 0 ? order : order.toReversed()) await inPage(browser, async page => {
      for (const fixture of fixtures) {
        const result = await bench(page, fixture, mode, block === 0);
        const after = await page.evaluate(() => window.__voxkeraInstances.clear());
        clearCheck(result.baseline, after);
        const row = { block: block + 1, suite: fixture.name, ...result, after };
        rows.push(row);
        record(row);
      }
    });
    console.log(`${task} block ${block + 1}/${blocks} passed`);
  }
  await browser.close(); browser = undefined;
  const memory = [];
  if (!values.smoke && !values.poses) for (let block = 0; block < 3; block++) for (const mode of [...modes.slice(block), ...modes.slice(0, block)]) {
    browser = await launch();
    try {
      memory.push(await inPage(browser, async page => {
        const probe = await createBrowserMemoryProbe(browser, page);
        try {
          const before = await probe.snapshot();
          const result = await bench(page, fixtures[1], mode, false);
          const loaded = await probe.snapshot();
          const after = await page.evaluate(() => window.__voxkeraInstances.clear());
          clearCheck(result.baseline, after);
          return { block: block + 1, mode, before, loaded, unloaded: await probe.snapshot() };
        } finally { await probe.close(); }
      }));
    } finally { await browser.close(); browser = undefined; }
  }
  const compare = (baseline, candidates) => Object.fromEntries(fixtures.map(({ name }) => [name, Object.fromEntries(candidates.map(mode => {
    const median = (id, method) => describe(rows.find(row => row.suite === name && row.mode === method && row.block === id).samples.map(frame => frame.sceneMs)).p50;
    const deltas = Array.from({ length: blocks }, (_, i) => median(i + 1, mode) - median(i + 1, baseline));
    const gains = Array.from({ length: blocks }, (_, i) => 1 - median(i + 1, mode) / median(i + 1, baseline));
    return [mode, { deltas, gains, faster: deltas.filter(delta => delta < 0).length, medianGain: describe(gains).p50 }];
  }))]));
  write('correctness.json', checks);
  write('summary.json', { ...provenance, environment, blocks, frameCount, frames: rows.length * frameCount,
    suites: summarize(rows), paired: compare(modes[0], modes.slice(1)),
    ...(values.poses && { pairedToThin: compare('thin', modes.slice(2)) }), memory });
  console.log(`${task} artifacts: ${out}`);
} catch (error) {
  console.error(`Partial ${task} evidence: ${out}`);
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
