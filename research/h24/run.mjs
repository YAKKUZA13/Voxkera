import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { root, walk } from '../../scripts/lib.mjs';
import { scenarios, seed, threshold, variants, viewport, workload } from './cases.mjs';
import { installTerrainBuffers, terrainPlugin } from './hooks.mjs';
import { summarize } from './summarize.mjs';

const { values } = parseArgs({ options: {
  'wave-a': { type: 'string' }, channel: { type: 'string', default: 'msedge' }, software: { type: 'boolean' },
  campaign: { type: 'string', default: 'performance' }, smoke: { type: 'boolean' }, blocks: { type: 'string' },
  repeats: { type: 'string' }, output: { type: 'string' }, cases: { type: 'string' }, variants: { type: 'string' },
  confirm: { type: 'boolean' },
} });
const waveA = path.resolve(values['wave-a'] ?? root);
const campaign = values.campaign;
const blocks = Number(values.blocks ?? (values.smoke || campaign === 'correctness' ? 1 : 7));
const repeats = Number(values.repeats ?? (values.smoke || campaign === 'correctness' ? 1 : 4));
assert.ok(['performance', 'correctness', 'mixed'].includes(campaign));
assert.ok(Number.isInteger(blocks) && blocks >= 1 && Number.isInteger(repeats) && repeats >= 1);
const terrain = path.join(root, 'examples/terrain');
const character = path.join(waveA, 'examples/character');
const outBase = path.resolve(root, values.output ?? 'artifacts/research/h24');
mkdirSync(outBase, { recursive: true });
const out = mkdtempSync(path.join(outBase, `${campaign}-`));
const built = path.join(out, 'dist');
const plan = values.cases ? values.cases.split(',').map(id => {
  const match = scenarios.find(scenario => scenario.id === id);
  assert.ok(match, `Unknown H24 case ${id}`);
  return match;
}) : scenarios;
const defs = new Map(plan.map(scenario => [scenario.id, workload(scenario)]));
const selectedVariants = values.variants?.split(',') ?? variants;
assert.ok(new Set(selectedVariants).size === selectedVariants.length && selectedVariants.every(name => variants.includes(name)));
if (values.confirm) {
  assert.equal(campaign, 'performance');
  assert.equal(blocks, 7);
  assert.equal(repeats, 44);
  assert.deepEqual(selectedVariants.toSorted(), ['chunk', 'hybrid']);
  assert.deepEqual(plan.map(scenario => scenario.id).toSorted(), ['W2', 'local-1', 'seam-8']);
}
const sha = value => createHash('sha256').update(value).digest('hex');
const digest = file => sha(readFileSync(file));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const profileArgs = values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11'];
const config = {
  study: 'H24', revision, dirty: git('status', '--short'), campaign, blocks, repeats, seed, threshold, viewport,
  renderer: 'Babylon WebGL2', variants: selectedVariants, confirm: Boolean(values.confirm), defaultAnchor: { backend: 'scalar', update: 'chunk', upload: 'rebuild' },
  pairedBaseline: { backend: 'transfer-packed', workers: 2, update: 'chunk', upload: 'rebuild' },
  waveA, args: profileArgs, lockfileSha256: digest(path.join(root, 'package-lock.json')),
  sourceHashes: Object.fromEntries(walk(path.join(terrain, 'src')).map(file => [path.relative(root, file).replaceAll(path.sep, '/'), digest(file)])),
  driverHashes: Object.fromEntries(['run.mjs', 'cases.mjs', 'hooks.mjs', 'oracle.mjs', 'summarize.mjs'].map(file =>
    [file, digest(path.join(root, 'research/h24', file))])),
  comparatorSha256: digest(path.join(waveA, 'research/h23/voxel-faces.mjs')),
  referenceDriverSha256: digest(path.join(waveA, 'research/h27/run.mjs')),
  referenceConfigSha256: digest(path.join(waveA, 'research/h27/results/pilot-DOEG91/config.json')),
  scenarios: plan.map(scenario => ({ ...scenario, workloadSha256: sha(JSON.stringify(defs.get(scenario.id))) })),
};
const write = (file, value) => writeFileSync(path.join(out, file), JSON.stringify(value, null, 2) + '\n');
let browser, terrainServer, characterServer;
const rows = [];
const writeRaw = row => {
  const full = { study: 'H24', revision, seed, environmentId: config.environmentId, ...row };
  rows.push(full);
  appendFileSync(path.join(out, 'trials.ndjson'), JSON.stringify(full) + '\n');
};
console.log(out);

function address(server) { return `http://127.0.0.1:${server.httpServer.address().port}`; }

function terrainUrl(origin, variant, details = false, ranges = false) {
  const query = { 'terrain-benchmark': '1', 'terrain-diagnostics': '1', 'terrain-lod-test': '1', h24: '1' };
  if (variant !== 'default') Object.assign(query, { 'mesh-update': variant === 'hybrid' ? 'mask' : variant,
    'mesh-backend': 'transfer-packed', 'mesh-workers': '2' });
  if (variant === 'hybrid') query['h24-hybrid'] = '1';
  if (ranges) Object.assign(query, { 'mesh-upload': 'ranges', 'upload-kib': String(ranges) });
  if (details) query['terrain-culling-test'] = '1';
  return `${origin}/terrain/?${new URLSearchParams(query)}`;
}

async function open(variant, { ranges = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(installTerrainBuffers);
    await page.exposeBinding('__voxkeraTerrainDriveInput', ({ page }) => page.keyboard.press('KeyD'));
    await page.goto(terrainUrl(address(terrainServer), variant, false, ranges), { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__voxkeraTerrain?.h24);
    return { context, page, errors };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function reset(page, scenario, step = null) {
  return page.evaluate(async ({ fixture, side, count, aim, seed, step }) => {
    const api = window.__voxkeraTerrain;
    const start = await api.reset(fixture, side, seed, count, undefined, step ?? undefined);
    if (aim) await api.aim(...aim);
    await api.queryTerrain({ origin: [0, side + 1, 0], direction: [0, -1, 0] });
    await api.telemetry();
    return { ...start, initial: api.memoryState(), ownership: api.cpuOwnership(), state: api.h24.state() };
  }, { ...scenario, seed, step });
}

async function execute(page, work) {
  return page.evaluate(async ({ commands, ray }) => {
    const api = window.__voxkeraTerrain, gl = window.__h24Buffers;
    await api.telemetry();
    gl.begin();
    api.h24.ray(ray);
    const edit = await api.edit(commands);
    const buffers = gl.read(), upload = api.uploadStatus(), memory = api.memoryState(), state = api.h24.state();
    const telemetry = await api.telemetry();
    return { edit, buffers, upload, memory, state, telemetry, ownership: api.cpuOwnership() };
  }, work);
}

function checkClosure(first, result, variant, threshold) {
  const { edit, state } = result;
  assert.ok(edit.edits.length && edit.input && edit.h24Picking);
  const { at, handledAt, renderedAt } = edit.input;
  assert.ok(at <= handledAt && handledAt <= renderedAt);
  assert.ok(edit.chunks.every(chunk => chunk.epoch === edit.epoch));
  assert.equal(state.epoch, edit.epoch);
  const side = state.regionSide;
  const overlap = (value, start) => value >= start - 1 && value <= start + side;
  const regions = first.chunks.map(chunk => [chunk.chunk, chunk.coordinate.map(value => value * side)]);
  assert.equal(regions.length, state.volumes);
  const expected = new Map();
  for (const [id, origin] of regions) {
    const planes = [new Set(), new Set(), new Set()];
    let dirty = false;
    for (const { x, y, z } of edit.edits) {
      const point = [x, y, z];
      if (!point.every((value, axis) => overlap(value, origin[axis]))) continue;
      dirty = true;
      for (let axis = 0; axis < 3; axis++) {
        const a = point[axis] - origin[axis];
        for (const plane of [a, a + 1]) if (plane >= 0 && plane <= side) planes[axis].add(plane);
      }
    }
    if (dirty) expected.set(id, planes.map(axis => [...axis].sort((a, b) => a - b)));
  }
  assert.deepEqual(edit.dirty, [...expected.keys()].sort((a, b) => a - b));
  const jobs = edit.chunks.map(chunk => chunk.chunk).sort((a, b) => a - b);
  assert.deepEqual(jobs, variant === 'full' ? regions.map(([id]) => id).sort((a, b) => a - b) : edit.dirty);
  let maxPlaneCoverage = 0, fallback = 0;
  for (const chunk of edit.chunks) {
    if (!expected.has(chunk.chunk)) continue;
    const planes = expected.get(chunk.chunk);
    const coverage = planes.reduce((n, axis) => n + axis.length, 0) / (3 * (side + 1));
    maxPlaneCoverage = Math.max(maxPlaneCoverage, coverage);
    if (variant === 'hybrid' && coverage >= threshold) {
      assert.equal(chunk.planes, undefined);
      fallback++;
    } else if (variant === 'mask' || variant === 'hybrid') assert.deepEqual(chunk.planes, planes);
  }
  return { maxPlaneCoverage, fallback };
}

function metrics(result, additional) {
  const { edit, buffers, telemetry, memory, ownership } = result;
  const work = name => edit.chunks.reduce((sum, chunk) => sum + chunk.times[name], 0);
  const frames = telemetry.frames.filter(frame => Number.isFinite(frame.intervalMs) && frame.start >= edit.startedAt &&
    frame.start - frame.intervalMs <= edit.rendered.end && frame.start <= edit.rendered.end);
  const max = data => data.length ? Math.max(...data) : null;
  const inputDuringWork = edit.input.at >= edit.startedAt && edit.input.at <= edit.rendered.end;
  const output = {
    ...additional,
    readyMs: edit.rendered.end - edit.startedAt,
    firstDrawMs: edit.firstVisible ? edit.firstVisible.end - edit.startedAt : null,
    pickingMs: edit.h24Picking.latencyMs,
    handlerMs: edit.input.handledAt - edit.input.at,
    inputFrameMs: edit.input.renderedAt - edit.input.at,
    inputWorkFrameMs: inputDuringWork ? edit.input.renderedAt - edit.input.at : null,
    outsideInputFrameMs: inputDuringWork ? null : edit.input.renderedAt - edit.input.at,
    maxFrameGapMs: max(frames.map(frame => frame.intervalMs)),
    frameBudgetMisses: frames.filter(frame => frame.intervalMs > 1000 / 60).length,
    frameSamples: frames.length,
    meshCpuMs: work('meshMs'), voxelCpuMs: work('voxelMs'), packCpuMs: work('packMs'),
    mergeCpuMs: edit.chunks.reduce((sum, chunk) => sum + chunk.mergeMs, 0),
    workerAllocatedBytes: edit.chunks.some(chunk => chunk.writer)
      ? edit.chunks.reduce((sum, chunk) => sum + (chunk.writer?.allocatedBytes ?? 0), 0) : null,
    workerCopiedBytes: edit.chunks.some(chunk => chunk.writer)
      ? edit.chunks.reduce((sum, chunk) => sum + (chunk.writer?.copiedBytes ?? 0), 0) : null,
    transferBytes: edit.chunks.reduce((sum, chunk) => sum + chunk.outputTransferBytes, 0),
    submittedGeometryBytes: edit.chunks.reduce((sum, chunk) => sum + chunk.outputBytes, 0),
    glUploadBytes: buffers?.written ?? null, glCreated: buffers?.created ?? null, glDeleted: buffers?.deleted ?? null,
    glPeakBytes: buffers?.peak ?? null, glResidentBytes: buffers?.bytes ?? null,
    residentGeometryBytes: memory.geometryBytes, packetBytes: ownership.packetBytes, meshes: memory.meshes,
    drawCalls: max(frames.map(frame => frame.drawCalls)), jobs: edit.chunks.length, dirty: edit.dirty.length,
    changed: edit.edits.length, workerQuads: edit.chunks.reduce((sum, chunk) => sum + chunk.generatedQuads, 0),
    publishedQuads: edit.chunks.reduce((sum, chunk) => sum + chunk.quads, 0),
  };
  return output;
}

const proofs = new Map();
async function correctness(page, identity, result, shouldReadGpu = false) {
  const proof = await page.evaluate(async readGpu => {
    const api = window.__voxkeraTerrain;
    const oracle = await api.h24.audit();
    const { contentHash, meshHashes } = await api.inspect();
    if (readGpu) api.verifyGpu();
    return { ...oracle, contentHash, meshHashes };
  }, shouldReadGpu);
  const label = `${identity.scenario}/${identity.trial}/${identity.block}`;
  if (identity.variant === 'chunk') proofs.set(label, proof);
  else if (proofs.has(label)) {
    const baseline = proofs.get(label);
    assert.deepEqual([proof.contentHash, proof.unitFaces], [baseline.contentHash, baseline.unitFaces]);
    if (identity.variant !== 'brick') assert.deepEqual(proof.meshHashes, baseline.meshHashes);
  }
  assert.equal(proof.epoch, result.state.epoch);
  return proof;
}

async function races(page, variant) {
  const original = scenarios.find(value => value.id === 'W2');
  await reset(page, original);
  const details = await page.evaluate(async () => {
    const api = window.__voxkeraTerrain, point = [[31, 31, 8]];
    const race = await api.race({ points: point, material: 2 }, { points: point, material: 3 });
    const checked = await api.h24.audit();
    const pick = await api.queryTerrain({ origin: [31, 33, 8], direction: [0, -1, 0] });
    const before = api.h24.state();
    api.clear();
    return { race, checked, pick, before, after: api.memoryState(), ownership: api.cpuOwnership(), workers: api.mesherStatus() };
  });
  assert.ok(details.race.scheduler.discarded > 0);
  assert.ok(details.race.chunks.length && details.race.chunks.every(chunk => chunk.epoch === details.race.epoch));
  assert.equal(details.pick?.material, 3);
  assert.deepEqual(details.after, { meshes: 0, geometries: 0, geometryBytes: 0 });
  assert.equal(details.ownership.packetBytes + details.ownership.activeIds, 0);
  writeRaw({ variant, scenario: 'cold-stale-race-and-clear', outcome: 'completed', details });
}

async function lod(page, variant) {
  const scenario = { ...scenarios[0], count: 16, aim: undefined };
  await reset(page, scenario, 2);
  const detail = await page.evaluate(async () => {
    const api = window.__voxkeraTerrain;
    const ray = { origin: [31, 33, 8], direction: [0, -1, 0] };
    const fine = await api.setRenderDetail('fine');
    api.h24.ray(ray);
    const edit = await api.edit([{ points: [[31, 31, 8]], material: 2 }]);
    const distant = await api.setRenderDetail('distant');
    const oracle = await api.verifyLod();
    const pick = await api.queryTerrain(ray);
    const again = await api.setRenderDetail('fine');
    return { fine, edit, distant, again, oracle, pick };
  });
  assert.equal(detail.pick?.material, 2);
  assert.equal(detail.fine.lod.distant.length, 0);
  assert.ok(detail.distant.lod.distant.length > 0);
  assert.equal(detail.again.lod.distant.length, 0);
  writeRaw({ variant, scenario: 'lod-fine-distant-fine', outcome: 'completed', detail });
}

async function lifecycleStress() {
  const { context, page, errors } = await open('chunk', { ranges: 128 });
  try {
    await reset(page, scenarios[0]);
    const stress = Array.from({ length: 8 }, (_, chunk) => Array.from({ length: 16 }, (_, index) =>
      [(chunk % 4) * 32 + 4 + index, 14, Math.floor(chunk / 4) * 32 + 7 + index % 5])).flat();
    const race = await page.evaluate(points => window.__voxkeraTerrain.raceUpload({ points }, { points, material: 3 }), stress);
    assert.ok(race.discardedMeshes > 0 && race.scheduler.discarded > 0);
    assert.ok(race.chunks.length > 0 && race.chunks.every(chunk => chunk.epoch === race.epoch));
    const status = await page.evaluate(async () => {
      const terrain = window.__voxkeraTerrain;
      const frame = [];
      const ray = { origin: [31, 33, 8], direction: [0, -1, 0] };
      for (let index = 0; index < 12; index++) {
        terrain.h24.ray(ray);
        const result = await terrain.edit([{ points: [[31, 31, 8]] }]);
        frame.push({ epoch: result.epoch, pick: result.h24Picking.actual, ownership: terrain.cpuOwnership() });
      }
      const audit = await terrain.h24.audit();
      terrain.verifyGpu();
      const sensors = { scene: terrain.memoryState(), workers: terrain.mesherStatus(), upload: terrain.uploadStatus() };
      terrain.clear();
      return { frame, audit, sensors, after: terrain.memoryState(), upload: terrain.uploadStatus(), workers: terrain.closeWorkers() };
    });
    assert.equal(status.frame.length, 12);
    assert.ok(status.frame.every((sample, index, list) => index === 0 || sample.epoch === list[index - 1].epoch + 1));
    assert.deepEqual(status.after, { meshes: 0, geometries: 0, geometryBytes: 0 });
    assert.equal(status.upload.residentBytes, 0);
    assert.deepEqual(errors, []);
    writeRaw({ variant: 'ranges-128KiB', scenario: 'upload-cancellation-and-endurance', outcome: 'completed', details: { race, status } });
  } finally { await context.close(); }
}

async function runVariant(variant, block) {
  const { context, page, errors } = await open(variant);
  let current = null;
  try {
    const workloadPlan = variant === 'default' ? [scenarios[0]] : plan;
    for (const scenario of workloadPlan) {
      const work = defs.get(scenario.id) ?? workload(scenario);
      const first = await reset(page, scenario);
      assert.equal(first.updateMode, variant === 'hybrid' ? 'mask' : variant === 'default' ? 'chunk' : variant);
      assert.equal(first.mesher.backend, variant === 'default' ? 'scalar' : 'transfer-packed');
      writeRaw({ phase: 'cold', scenario: scenario.id, variant, block, outcome: 'completed',
        metrics: { readyMs: first.rendered.end - first.startedAt, residentGeometryBytes: first.initial.geometryBytes } });
      const trials = scenario.kind === 'w2' && !values.confirm ? 1 : repeats;
      for (let trial = 1; trial <= trials; trial++) {
        current = { scenario: scenario.id, variant, block, trial, phase: 'edit' };
        if (values.confirm) await page.evaluate(async ({ aim, restore }) => {
          const terrain = window.__voxkeraTerrain;
          if (restore) {
            const reset = await terrain.edit([{ points: [[31, 31, 8]], material: 0 }]);
            if (reset.edits.length !== 1 || reset.edits[0].from !== 2) throw new Error('W2 warm fixture restore failed');
          }
          await terrain.aim(...aim);
        }, { aim: scenario.aim, restore: scenario.kind === 'w2' && trial > 1 });
        const before = await execute(page, work);
        const closure = checkClosure(first, before, variant, threshold);
        const proof = campaign === 'correctness' ? await correctness(page, current, before, variant !== 'default') : undefined;
        assert.deepEqual(errors, []);
        const { edit, buffers, upload, memory, state, telemetry, ownership } = before;
        writeRaw({ ...current, outcome: 'completed', metrics: metrics(before, closure), edit: {
          startedAt: edit.startedAt, rendered: edit.rendered, input: edit.input, picking: edit.h24Picking,
          chunks: edit.chunks, dirty: edit.dirty, scheduler: edit.scheduler, epoch: edit.epoch,
        }, buffers, upload, memory, state, telemetry, ownership, proof });
      }
    }
    if (campaign === 'correctness' && !values.cases && variant !== 'default') {
      await races(page, variant);
      if (variant === 'chunk' || variant === 'hybrid') await lod(page, variant);
    }
    assert.deepEqual(await page.evaluate(() => window.__voxkeraTerrain.clear()), { meshes: 0, geometries: 0 });
    assert.deepEqual(errors, []);
  } catch (error) {
    writeRaw({ ...(current ?? { variant, block }), outcome: 'failed', messages: errors, error: error.stack });
    throw error;
  } finally { await context.close(); }
}

async function runMixed(variant, block, sources) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(installTerrainBuffers);
    await page.exposeBinding('__voxkeraDriveInput', ({ page }) => page.keyboard.press('KeyD'));
    await page.goto(`${address(characterServer)}/?model-benchmark=batch&runtime-model-pipeline=worker-2`);
    await page.waitForFunction(() => window.__voxkeraModelBatch);
    await page.evaluate(async ({ url, sources }) => {
      await window.__voxkeraModelBatch.setSources(sources);
      const frame = document.createElement('iframe');
      frame.id = 'h24-terrain';
      frame.src = url;
      frame.style.cssText = 'position:fixed;bottom:0;right:0;width:320px;height:240px;pointer-events:none;border:0';
      document.body.append(frame);
    }, { url: terrainUrl(address(characterServer), variant), sources: sources.map(source => source.text) });
    await page.waitForFunction(() => document.getElementById('h24-terrain').contentWindow.__voxkeraTerrain?.h24);
    const output = await page.evaluate(async ({ seed, work }) => {
      const host = document.getElementById('h24-terrain').contentWindow;
      const terrain = host.__voxkeraTerrain;
      const [model, ground] = await Promise.all([window.__voxkeraModelBatch.run(16, 'unique', true), (async () => {
        const gen = await terrain.reset('mixed', 32, seed, 8);
        terrain.h24.ray(work.ray);
        const edit = await terrain.edit(work.commands);
        return { gen, edit };
      })()]);
      const audit = await terrain.h24.audit();
      const meshHashes = (await terrain.inspect()).meshHashes;
      return { model, ground, audit, meshHashes, origin: performance.timeOrigin, terrainOrigin: terrain.timeOrigin };
    }, { seed, work: workload(scenarios[0]) });
    const { model, ground, origin, terrainOrigin } = output;
    assert.deepEqual(model.jobs.map(job => job.hash), sources.map(source => source.hash));
    assert.deepEqual(model.baseline, model.afterDisposal);
    assert.equal(model.remainingInstances, 0);
    assert.ok(model.models.every(item => item.activeMeshes > 0));
    assert.equal(ground.edit.h24Picking.actual?.material, 2);
    assert.deepEqual(errors, []);
    const delta = terrainOrigin - origin;
    const overlap = Math.min(model.readyRenderAt, ground.edit.rendered.end + delta) - Math.max(model.startedAt, ground.gen.startedAt + delta);
    const workerPairs = model.jobs.reduce((count, { timing }) =>
      count + [...ground.gen.chunks, ...ground.edit.chunks].filter(chunk => chunk.dispatchAt + terrainOrigin < timing.preparedAt &&
        chunk.receivedAt + terrainOrigin > timing.dispatchedAt).length, 0);
    assert.ok(overlap > 0 && workerPairs > 0, 'Workers must overlap on the shared origin');
    const proof = sha(JSON.stringify([model.fingerprints, output.audit.unitFaces]));
    const group = `W5/${block}`;
    if (proofs.has(group)) assert.equal(proof, proofs.get(group));
    else proofs.set(group, proof);
    writeRaw({ scenario: 'W5', variant, block, outcome: 'completed',
      metrics: { overlap, workerPairs, modelReadyMs: model.readyRenderAt - model.startedAt,
        editReadyMs: ground.edit.rendered.end - ground.edit.startedAt,
        inputFrameMs: model.load.input.renderedAt - model.load.input.at,
        fullReadyMs: Math.max(model.readyRenderAt, ground.edit.rendered.end + delta) - Math.min(model.startedAt, ground.gen.startedAt + delta) },
      output });
  } finally { await context.close(); }
}

const options = { configFile: false, logLevel: 'error', preview: { host: '127.0.0.1', port: 0, strictPort: true } };
try {
  await build({ root: terrain, base: '/terrain/', configFile: false, logLevel: 'error',
    plugins: [terrainPlugin(root, waveA, threshold)], build: { outDir: built } });
  config.builds = Object.fromEntries(walk(built).map(file => [path.relative(built, file).replaceAll(path.sep, '/'), digest(file)]));
  terrainServer = await preview({ ...options, root: terrain, base: '/terrain/', build: { outDir: built } });
  browser = await chromium.launch({ channel: values.channel, headless: true, args: profileArgs });
  const session = await browser.newBrowserCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  await session.detach();
  let powerPlan = null;
  try { powerPlan = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8', windowsHide: true }).trim(); } catch {}
  config.environmentId = `${values.channel}-${browser.version()}-${values.software ? 'software' : 'd3d11'}`;
  write('environment.json', { id: config.environmentId, os: os.version(), cpu: os.cpus()[0].model.trim(),
    logicalCpus: os.availableParallelism(), node: process.version, browser: browser.version(), gpu: gpu.devices,
    renderer: gpu.auxAttributes?.glRenderer, powerPlan, args: profileArgs });
  write('config.json', config);
  if (campaign === 'mixed') {
    characterServer = await preview({ ...options, root: character,
      preview: { ...options.preview, proxy: { '/terrain': address(terrainServer) } } });
    const { modelFixtures } = await import(pathToFileURL(path.join(waveA, 'scripts/benchmark-models.mjs')).href);
    const sources = modelFixtures(readFileSync(path.join(character, 'dist/characters/black-gold-knight.json')), 16).variants;
    const waveConfig = JSON.parse(readFileSync(path.join(waveA, 'research/h27/results/pilot-DOEG91/config.json'), 'utf8'));
    assert.deepEqual(sources.map(source => source.hash), waveConfig.model.sourceHashes.slice(0, 16));
    for (let block = 1; block <= blocks; block++) {
      for (const variant of block % 2 ? ['chunk', 'hybrid', 'mask'] : ['mask', 'hybrid', 'chunk']) await runMixed(variant, block, sources);
    }
  } else {
    for (let block = 1; block <= blocks; block++) {
      const offset = (block - 1) % selectedVariants.length;
      const order = campaign === 'correctness' ? selectedVariants : [...selectedVariants.slice(offset), ...selectedVariants.slice(0, offset)];
      for (const variant of order) await runVariant(variant, block);
    }
    if (!values.cases) {
      await runVariant('default', 1);
      if (campaign === 'correctness') await lifecycleStress();
    }
  }
} catch (error) {
  if (!rows.some(row => row.outcome === 'failed')) writeRaw({ outcome: 'failed', error: error.stack });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await characterServer?.close();
  await terrainServer?.close();
  write('summary.json', summarize(rows, config));
}
