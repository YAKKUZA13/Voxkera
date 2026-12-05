import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { root, walk } from './lib.mjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, channel: { type: 'string' }, software: { type: 'boolean' }, output: { type: 'string' },
} });
const blocks = values.smoke ? 1 : 7;
const modes = ['babylon', 'bounds', 'hierarchy', 'distance'];
const layouts = [
  { name: 'mixed-8', fixture: 'mixed', count: 8, columns: 4, side: 16, fogEnd: 0 },
  { name: 'sparse-256', fixture: 'sparse', count: 256, columns: 16, side: 16, fogEnd: 112 },
  ...(values.smoke ? [] : [{ name: 'sparse-1024', fixture: 'sparse', count: 1024, columns: 32, side: 16, fogEnd: 112 }]),
];
const motions = [
  { name: 'sprint', steps: values.smoke ? 6 : 16 },
  { name: 'teleport', steps: values.smoke ? 4 : 8 },
  { name: 'edge', steps: values.smoke ? 6 : 16 },
];
const terrain = path.join(root, 'examples', 'terrain');
const artifacts = path.resolve(root, values.output ?? 'artifacts/optimization/terrain-visibility');
mkdirSync(artifacts, { recursive: true });
const out = mkdtempSync(path.join(artifacts, values.smoke ? 'smoke-' : 'run-'));
const json = (file, value) => writeFileSync(path.join(out, file), JSON.stringify(value, null, 2) + '\n');
const record = (file, value) => appendFileSync(path.join(out, file), JSON.stringify(value) + '\n');
const channel = values.channel ?? 'msedge';
const viewport = { width: 1280, height: 800 };
const softwarePixelTolerance = { changedFraction: .00001, maxChannelDelta: 16 };
const sha = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
  'packages', 'examples', 'scripts', 'package.json', 'package-lock.json').split('\0').filter(Boolean).sort();
const provenance = {
  head: git('rev-parse', 'HEAD'), sourceSha256: sha(files.map(file => `${file}\0${sha(readFileSync(path.join(root, file)))}\n`).join('')),
  build: Object.fromEntries(walk(path.join(terrain, 'dist')).map(file =>
    [path.relative(path.join(terrain, 'dist'), file).split(path.sep).join('/'), sha(readFileSync(file))])),
};

const server = await preview({ root: terrain, configFile: false, logLevel: 'silent',
  preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}/?terrain-benchmark=1&terrain-diagnostics=1&terrain-culling-test=1&mesh-backend=transfer-packed&mesh-workers=2`;

function installSoftwareReadback() {
  const native = WebGL2RenderingContext.prototype.readPixels;
  const references = new Map();
  let samples;
  WebGL2RenderingContext.prototype.readPixels = function (...args) {
    const result = native.apply(this, args);
    if (samples && this.canvas.id === 'terrain' && args[2] === this.drawingBufferWidth && args[3] === this.drawingBufferHeight &&
        args[6] instanceof Uint8Array) samples.push(args[6].slice());
    return result;
  };
  window.__visibilityReadback = {
    arm() { samples = []; },
    finish(key, baseline, mismatches, expectedCount) {
      const observed = samples;
      samples = undefined;
      if (observed.length !== expectedCount) throw new Error('Missing software readback');
      if (baseline) { references.set(key, observed); return []; }
      const reference = references.get(key);
      return mismatches.map(index => {
        const actual = observed[index], expected = reference[index];
        let changedPixels = 0, maxChannelDelta = 0;
        if (actual.length !== expected.length) throw new Error('Software framebuffer dimensions changed');
        for (let pixel = 0; pixel < actual.length; pixel += 4) {
          let delta = 0;
          for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(actual[pixel + c] - expected[pixel + c]));
          if (delta) changedPixels++;
          maxChannelDelta = Math.max(maxChannelDelta, delta);
        }
        return { index, changedPixels, maxChannelDelta, changedFraction: changedPixels / (actual.length / 4) };
      });
    },
    clear() { references.clear(); },
  };
}

async function setMode(page, mode, fogEnd) {
  return page.evaluate(({ mode, fogEnd }) => window.__voxkeraTerrain.setCullingMode(mode, fogEnd), { mode, fogEnd });
}

async function route(page, motion, capture) {
  return page.evaluate(({ motion, capture }) => window.__voxkeraTerrain.cullingRoute(motion.name, motion.steps, capture), { motion, capture });
}

function frameMetrics(result) {
  const { frames, telemetry } = result;
  const cpu = new Map(telemetry.frames.map(frame => [frame.start, frame]));
  const gpu = new Map(telemetry.gpu.map(frame => [frame.start, frame.gpuMs]));
  return frames.map(frame => {
    const render = cpu.get(frame.start);
    assert.ok(render, 'Missing active-mesh timing');
    assert.ok(Number.isFinite(render.activeMeshesMs));
    assert.deepEqual(frame.drawn, frame.visible);
    return { cpuMs: render.cpuMs, activeMeshesMs: render.activeMeshesMs, intervalMs: frame.intervalMs,
      gpuMs: gpu.get(frame.start), drawCalls: render.drawCalls, visible: frame.drawn.length, ...frame.selection };
  });
}

function compareFrame(actual, reference, comparison, description, softwareDelta) {
  assert.deepEqual(actual.position, reference.position, description);
  assert.deepEqual(actual.target, reference.target, description);
  if (actual.pixels.hash !== reference.pixels.hash) {
    assert.ok(comparison === 'distance' && softwareDelta?.maxChannelDelta <= softwarePixelTolerance.maxChannelDelta &&
      softwareDelta.changedFraction <= softwarePixelTolerance.changedFraction,
      `${description} visible pixels changed ${JSON.stringify(softwareDelta)}`);
  }
  assert.deepEqual(actual.drawn, actual.visible, description);
  if (comparison === 'exact') assert.deepEqual(actual.drawn, reference.drawn, description);
  else {
    const drawn = new Set(reference.drawn);
    assert.ok(actual.drawn.every(id => drawn.has(id)), `${description} additional draw`);
    if (comparison === 'distance') assert.equal(reference.drawn.length - actual.drawn.length, actual.selection.distanceRejected, description);
  }
}

async function controls(page, layout) {
  const native = new Map(), flat = new Map();
  for (const mode of modes) {
    await setMode(page, mode, layout.fogEnd);
    for (const motion of motions) {
      if (values.software) await page.evaluate(() => window.__visibilityReadback.arm());
      const { frames } = await route(page, motion, true);
      assert.equal(frames.length, motion.steps);
      assert.ok(frames.every(frame => frame.pixels.differentFromFirst > 0));
      const key = motion.name;
      if (mode === 'babylon') native.set(key, frames);
      if (mode === 'bounds') flat.set(key, frames);
      const reference = mode === 'bounds' || mode === 'babylon' ? native : flat;
      const comparison = mode === 'bounds' ? 'subset' : mode === 'distance' && layout.fogEnd ? 'distance' : 'exact';
      const referenceFrames = reference.get(key);
      const mismatches = frames.flatMap((frame, i) => frame.pixels.hash !== referenceFrames[i].pixels.hash ? [i] : []);
      const softwareDeltas = values.software ? await page.evaluate(({ key, baseline, mismatches, count }) =>
        window.__visibilityReadback.finish(key, baseline, mismatches, count),
      { key, baseline: mode === 'babylon', mismatches, count: frames.length }) : [];
      frames.forEach((frame, i) => compareFrame(frame, referenceFrames[i], comparison,
        `${layout.name} ${mode} ${key}/${i}`, softwareDeltas.find(delta => delta.index === i)));
      if (mode === 'distance' && layout.fogEnd) {
        assert.ok(frames.some(frame => frame.selection.distanceRejected > 0), `Distance bands inactive on ${layout.name} ${key}`);
      }
      if (mode === 'babylon' && key === 'teleport') {
        await page.locator('#terrain').screenshot({ path: path.join(out, `${layout.name}-teleport.png`) });
      }
      record('correctness.ndjson', { suite: layout.name, mode, motion: key, frames, ...(values.software && { softwareDeltas }) });
    }
  }
  if (values.software) await page.evaluate(() => window.__visibilityReadback.clear());
}

async function editAndClear(page, layout) {
  // Put geometry above the previously occupied height across the first seam.
  await setMode(page, 'hierarchy', layout.fogEnd);
  const edited = await page.evaluate(() => window.__voxkeraTerrain.edit([{ points: [[15, 15, 8], [16, 15, 8]], material: 3 }], true));
  assert.deepEqual(edited.dirty, [0, 1]);
  assert.equal(edited.chunks.length, 2);
  assert.ok(edited.rendered.selection.indexBuildMs >= 0);
  const motion = { name: 'sprint', steps: 6 };
  const indexed = await route(page, motion, true);
  await setMode(page, 'babylon', layout.fogEnd);
  const ref = await route(page, motion, true);
  indexed.frames.forEach((frame, i) => compareFrame(frame, ref.frames[i], 'subset', `${layout.name} edited/${i}`));
  await setMode(page, 'hierarchy', layout.fogEnd);
  const cleared = await page.evaluate(() => window.__voxkeraTerrain.clear());
  const empty = await setMode(page, 'hierarchy', layout.fogEnd);
  assert.equal(cleared.meshes + cleared.geometries, 0);
  assert.equal(empty.selection.candidates + empty.drawn.length, 0);
  record('correctness.ndjson', { suite: layout.name, edit: edited, editedFrames: indexed.frames, cleared, empty });
}

function describe(values) {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const rank = q => sorted[Math.ceil(sorted.length * q) - 1];
  return sorted.length ? { n: sorted.length, p50: rank(.5), p95: rank(.95), p99: rank(.99), max: sorted.at(-1) } : { n: 0 };
}

function summaries(rows) {
  return Object.fromEntries(layouts.map(({ name }) => [name, Object.fromEntries(modes.map(mode => {
    const group = rows.filter(row => row.suite === name && row.mode === mode);
    const samples = group.flatMap(row => row.samples);
    const keys = Object.keys(samples[0]);
    return [mode, { ...Object.fromEntries(keys.map(key => [key, describe(samples.map(sample => sample[key]))])),
      longTasks: group.reduce((sum, row) => sum + row.longTasks.length, 0),
      indexBuildPerBlockMs: describe(group.filter(row => row.motion === motions[0].name).map(row => row.indexBuildMs)) }];
  }))]));
}

function pairRows(rows) {
  return Object.fromEntries(layouts.map(({ name }) => [name, Object.fromEntries(modes.slice(1).map(mode => {
    const value = (block, method) => describe(rows.filter(row => row.suite === name && row.mode === method && row.block === block)
      .flatMap(row => row.samples.map(frame => frame.cpuMs))).p50;
    const gains = Array.from({ length: blocks }, (_, i) => {
      const baseline = value(i + 1, 'babylon');
      return baseline > 0 ? 1 - value(i + 1, mode) / baseline : 0;
    });
    return [mode, { gains, faster: gains.filter(gain => gain > 0).length, medianGain: describe(gains).p50 }];
  }))]));
}

let browser;
try {
  browser = await chromium.launch({ channel, headless: true,
    args: values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11'] });
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  await cdp.detach();
  const environment = { browser: browser.version(), channel, cpu: os.cpus()[0].model.trim(), os: os.version(), viewport,
    renderer: gpu.auxAttributes?.glRenderer, node: process.version };
  const rows = [], worlds = [];
  for (const layout of layouts) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      if (values.software) await page.addInitScript(installSoftwareReadback);
      await page.goto(url);
      await page.waitForFunction(() => window.__voxkeraTerrain?.cullingRoute);
      const world = await page.evaluate(layout => window.__voxkeraTerrain.reset(layout.fixture, layout.side, 417, layout.count, layout.columns), layout);
      assert.equal(world.resources.meshes, layout.count);
      assert.equal(world.mesher.backend, 'transfer-packed');
      const canvas = await page.locator('#terrain').evaluate(canvas => ({ width: canvas.width, height: canvas.height }));
      const resources = await page.evaluate(() => window.__voxkeraTerrain.memoryState());
      worlds.push({ ...layout, canvas, resources, readyMs: world.rendered.end - world.startedAt });
      await controls(page, layout);
      for (let block = 0; block < blocks; block++) {
        const rotation = block % modes.length;
        const shifted = [...modes.slice(rotation), ...modes.slice(0, rotation)];
        for (const mode of block < modes.length ? shifted : shifted.toReversed()) {
          const configured = await setMode(page, mode, layout.fogEnd);
          for (const motion of motions) {
            const result = await route(page, motion, false);
            assert.equal(result.frames.length, motion.steps);
            const first = result.frames[0].start, last = result.frames.at(-1).end;
            const longTasks = result.telemetry.longTasks.filter(task => task.start <= last && task.start + task.durationMs >= first);
            const row = { suite: layout.name, block: block + 1, mode, motion: motion.name,
              frames: result.frames, samples: frameMetrics(result), longTasks, gpuSupported: result.telemetry.gpuSupported,
              indexBuildMs: configured.selection.indexBuildMs };
            rows.push(row);
            record('samples.ndjson', row);
          }
        }
        console.log(`V11 ${layout.name} block ${block + 1}/${blocks}`);
      }
      assert.deepEqual(await page.evaluate(() => window.__voxkeraTerrain.memoryState()), resources);
      if (layout.count === 8) await editAndClear(page, layout);
      else assert.deepEqual(await page.evaluate(() => window.__voxkeraTerrain.clear()), { meshes: 0, geometries: 0 });
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  json('summary.json', { ...provenance, environment, worlds, blocks, motions, frames: rows.reduce((n, row) => n + row.frames.length, 0),
    suites: summaries(rows), paired: pairRows(rows) });
  console.log(`V11 artifacts: ${out}`);
} catch (error) {
  console.error(`Partial V11 evidence: ${out}`);
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
