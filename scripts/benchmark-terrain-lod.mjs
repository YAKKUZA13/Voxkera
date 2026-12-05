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
import png from './png-visual-gate.cjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, channel: { type: 'string' }, software: { type: 'boolean' }, output: { type: 'string' },
} });
const blocks = values.smoke ? 1 : 7;
const modes = [{ name: 'fine' }, { name: 'coarse2', step: 2 }, { name: 'coarse4', step: 4 }];
const layouts = [
  { name: 'mixed-8', fixture: 'mixed', count: 8, columns: 4 },
  { name: 'mixed-64', fixture: 'mixed', count: 64, columns: 8 },
  ...(values.smoke ? [] : [{ name: 'sparse-64', fixture: 'sparse', count: 64, columns: 8 }]),
];
const motions = [{ name: 'sprint', steps: values.smoke ? 4 : 16 }, { name: 'teleport', steps: values.smoke ? 4 : 8 }];
const terrain = path.join(root, 'examples', 'terrain');
const artifacts = path.resolve(root, values.output ?? 'artifacts/optimization/terrain-lod');
mkdirSync(artifacts, { recursive: true });
const out = mkdtempSync(path.join(artifacts, values.smoke ? 'smoke-' : 'run-'));
const json = (file, value) => writeFileSync(path.join(out, file), JSON.stringify(value, null, 2) + '\n');
const record = (file, value) => appendFileSync(path.join(out, file), JSON.stringify(value) + '\n');
const channel = values.channel ?? 'msedge';
const viewport = { width: 1280, height: 800 };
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
const url = `http://127.0.0.1:${server.httpServer.address().port}/?terrain-benchmark=1&terrain-diagnostics=1&terrain-lod-test=1&mesh-backend=transfer-packed&mesh-workers=2`;

const ray = { origin: [15, 16, 8], direction: [0, -1, 0] };
const collision = { origin: [13, 14, 8], direction: [6, 0, 0] };
const nativeFrames = new Map(), nativeQueries = new Map();
const rasterTolerance = values.software ? .00002 : 0;

async function setDetail(page, detail, capture = false) {
  return page.evaluate(({ detail, capture }) => window.__voxkeraTerrain.setRenderDetail(detail, capture), { detail, capture });
}

async function queryTerrain(page) {
  return page.evaluate(async ({ ray, collision }) => ({
    pick: await window.__voxkeraTerrain.queryTerrain(ray),
    collision: await window.__voxkeraTerrain.queryTerrain(collision, 1),
  }), { ray, collision });
}

function rasterDiff(reference, image) {
  const a = png.decodePng(reference), b = png.decodePng(image);
  assert.equal(b.width, a.width); assert.equal(b.height, a.height);
  const foreground = (pixels, offset) => Math.abs(pixels[offset] - 23) > 2 ||
    Math.abs(pixels[offset + 1] - 36) > 2 || Math.abs(pixels[offset + 2] - 51) > 2;
  let silhouettes = 0, significant = 0, mean = 0;
  for (let i = 0; i < a.pixels.length; i += a.channels) {
    const j = i / a.channels * b.channels;
    const delta = Math.max(...[0, 1, 2].map(c => Math.abs(a.pixels[i + c] - b.pixels[j + c])));
    mean += delta;
    if (delta > 2) significant++;
    if (foreground(a.pixels, i) !== foreground(b.pixels, j)) silhouettes++;
  }
  const pixels = a.width * a.height;
  return { width: a.width, height: a.height, changedFraction: significant / pixels, silhouetteFraction: silhouettes / pixels, meanDelta: mean / pixels };
}

async function controls(page, layout, mode) {
  const canvas = page.locator('#terrain'), fine = await setDetail(page, 'fine', true);
  assert.ok(fine.pixels.differentFromFirst > 0);
  const fineImage = await canvas.screenshot();
  const before = await queryTerrain(page);
  assert.ok(before.pick && before.pick.t > 0);
  assert.equal(before.collision, null);
  if (!mode.step) {
    nativeFrames.set(layout.name, { frame: fine, image: fineImage });
    nativeQueries.set(layout.name, before);
    writeFileSync(path.join(out, `${layout.name}-fine.png`), fineImage);
    return;
  }

  const reference = nativeFrames.get(layout.name);
  const fineDiff = rasterDiff(reference.image, fineImage);
  assert.deepEqual(fine.drawn, reference.frame.drawn);
  assert.equal(fine.lod.drawnQuads, reference.frame.lod.drawnQuads);
  assert.deepEqual(before, nativeQueries.get(layout.name));
  assert.ok(fine.pixels.hash === reference.frame.pixels.hash || fineDiff.changedFraction <= rasterTolerance,
    JSON.stringify({ suite: layout.name, mode: mode.name, fineDiff }));
  const forced = await setDetail(page, 'distant', true);
  const distantImage = await canvas.screenshot();
  const distantDiff = rasterDiff(reference.image, distantImage);
  writeFileSync(path.join(out, `${layout.name}-${mode.name}.png`), distantImage);
  const distant = await page.evaluate(() => window.__voxkeraTerrain.verifyLod());
  assert.equal(distant.distant, layout.count);
  assert.ok(distant.checkedCollar > 0 && distant.seamFaces > 0);
  assert.ok(distant.changedCells > 0 && distant.changedColumns > 0);
  assert.deepEqual(await queryTerrain(page), before);
  await page.evaluate(() => window.__voxkeraTerrain.verifyGpu());

  const autoFrame = await setDetail(page, 'auto', true);
  const autoImage = await canvas.screenshot();
  const mixed = await page.evaluate(() => window.__voxkeraTerrain.verifyLod());
  assert.ok(mixed.distant > 0 && mixed.distant < layout.count);
  assert.ok(mixed.checkedCollar > 0 && mixed.seamFaces > 0);
  assert.deepEqual(await queryTerrain(page), before);
  await setDetail(page, 'fine');
  const matchingView = await page.evaluate(() => window.__voxkeraTerrain.aim(16 * .15, 16 * 1.2));
  assert.deepEqual(matchingView.position, autoFrame.position);
  const matchingImage = await canvas.screenshot();
  const autoDiff = rasterDiff(matchingImage, autoImage);
  writeFileSync(path.join(out, `${layout.name}-${mode.name}-auto.png`), autoImage);
  if (mode.name === 'coarse2') writeFileSync(path.join(out, `${layout.name}-fine-matching.png`), matchingImage);
  const hysteresis = await page.evaluate(() => window.__voxkeraTerrain.checkLodHysteresis());
  assert.deepEqual(hysteresis.map(sample => sample.distant), [false, false, true, true, false]);

  await setDetail(page, 'distant');
  const edited = await page.evaluate(() => window.__voxkeraTerrain.edit([{ points: [[15, 14, 8], [16, 14, 8]], material: 3 }], true));
  assert.deepEqual(edited.dirty, [0, 1]);
  assert.ok(edited.chunks.every(chunk => chunk.lod?.bytes > 0));
  const expected = { pick: { x: 15, y: 14, z: 8, t: 1.5, material: 3 },
    collision: { x: 15, y: 14, z: 8, t: .25, material: 3 } };
  assert.deepEqual(await queryTerrain(page), expected);
  const editedDistant = await page.evaluate(() => window.__voxkeraTerrain.verifyLod());
  await setDetail(page, 'fine');
  const editedFine = await page.evaluate(() => window.__voxkeraTerrain.verifyLod());
  assert.equal(editedFine.checkedCollar, 0);
  assert.deepEqual(await queryTerrain(page), expected);
  assert.ok(editedDistant.checkedCollar > 0 && editedDistant.seamFaces > 0);
  await page.evaluate(() => window.__voxkeraTerrain.verifyGpu());
  let replacement;
  if (layout.count === 8) {
    await setDetail(page, 'distant');
    const end = await page.evaluate(() => window.__voxkeraTerrain.race(
      { points: [[15, 14, 8]], material: 1 }, { points: [[15, 14, 8]], material: 2 }));
    const latest = await queryTerrain(page);
    assert.equal(latest.pick.material, 2);
    assert.equal(latest.collision.material, 2);
    assert.ok(end.epoch > edited.epoch);
    await page.evaluate(() => window.__voxkeraTerrain.verifyGpu());
    const surface = await page.evaluate(() => window.__voxkeraTerrain.verifyLod());
    replacement = { end, latest, surface };
  }
  record('correctness.ndjson', { suite: layout.name, mode: mode.name, fine, fineDiff, forced, distantDiff, distant,
    autoFrame, autoDiff, mixed, hysteresis, edited, editedFine, editedDistant, before, after: expected, replacement });
}

function metrics(route) {
  const { frames, telemetry } = route;
  const cpu = new Map(telemetry.frames.map(frame => [frame.start, frame]));
  const gpu = new Map(telemetry.gpu.map(frame => [frame.start, frame.gpuMs]));
  return frames.map(frame => {
    const render = cpu.get(frame.start);
    assert.ok(render);
    assert.deepEqual(frame.drawn, frame.visible);
    assert.equal(frame.drawn.length, new Set(frame.drawn).size);
    assert.equal(frame.drawn.length, render.drawCalls);
    return { cpuMs: render.cpuMs, gpuMs: gpu.get(frame.start), intervalMs: frame.intervalMs, drawCalls: render.drawCalls,
      drawnQuads: frame.lod.drawnQuads, distant: frame.lod.distant.length, lodSwitches: frame.lod.switches, lodUpdateMs: frame.lod.updateMs };
  });
}

function describe(values) {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const rank = q => sorted[Math.ceil(sorted.length * q) - 1];
  return sorted.length ? { n: sorted.length, p50: rank(.5), p95: rank(.95), p99: rank(.99), max: sorted.at(-1) } : { n: 0 };
}

function summaries(rows) {
  return Object.fromEntries(layouts.map(({ name }) => [name, Object.fromEntries(modes.map(({ name: mode }) => {
    const group = rows.filter(row => row.suite === name && row.mode === mode);
    const frames = group.flatMap(row => row.routes.flatMap(route => route.samples));
    const keys = Object.keys(frames[0]);
    return [mode, { ...Object.fromEntries(keys.map(key => [key, describe(frames.map(sample => sample[key]))])),
      readyMs: describe(group.map(row => row.reset.rendered.end - row.reset.startedAt)), layout: group[0].layout }];
  }))]));
}

function paired(rows) {
  return Object.fromEntries(layouts.map(({ name }) => [name, Object.fromEntries(modes.slice(1).map(({ name: mode }) => {
    const values = (block, method) => describe(rows.find(row => row.suite === name && row.mode === method && row.block === block)
      .routes.flatMap(route => route.samples.map(frame => frame.cpuMs))).p50;
    const gains = Array.from({ length: blocks }, (_, i) => 1 - values(i + 1, mode) / values(i + 1, 'fine'));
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
  const rows = [];
  for (const layout of layouts) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(url);
      await page.waitForFunction(() => window.__voxkeraTerrain?.lodRoute);
      for (let block = 0; block < blocks; block++) {
        const rotation = block % modes.length;
        const order = [...modes.slice(rotation), ...modes.slice(0, rotation)];
        for (const mode of block < modes.length || block % 2 === 0 ? order : order.toReversed()) {
          const reset = await page.evaluate(({ layout, mode }) =>
            window.__voxkeraTerrain.reset(layout.fixture, 16, 417, layout.count, layout.columns, mode.step), { layout, mode });
          assert.equal(reset.mesher.backend, 'transfer-packed');
          const uploaded = await page.evaluate(() => window.__voxkeraTerrain.measureLodLayout());
          assert.equal(uploaded.geometries, layout.count + (mode.step ? uploaded.distant : 0));
          assert.equal(uploaded.distant, mode.step ? layout.count : 0);
          const routes = [];
          for (const motion of motions) {
            const route = await page.evaluate(({ name, steps }) => window.__voxkeraTerrain.lodRoute(name, steps), motion);
            assert.equal(route.frames.length, motion.steps);
            routes.push({ motion: motion.name, ...route, samples: metrics(route) });
          }
          const row = { suite: layout.name, block: block + 1, mode: mode.name, layout: uploaded, reset, routes };
          rows.push(row);
          record('samples.ndjson', row);
          if (block === 0) await controls(page, layout, mode);
          const cleared = await page.evaluate(() => window.__voxkeraTerrain.clear());
          assert.deepEqual(cleared, { meshes: 0, geometries: 0 });
        }
        console.log(`V12 ${layout.name} block ${block + 1}/${blocks}`);
      }
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
  json('summary.json', { ...provenance, environment, blocks, layouts, motions,
    frames: rows.reduce((count, row) => count + row.routes.reduce((sum, route) => sum + route.frames.length, 0), 0),
    suites: summaries(rows), paired: paired(rows) });
  console.log(`V12 artifacts: ${out}`);
} catch (error) {
  console.error(`Partial V12 evidence: ${out}`);
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
