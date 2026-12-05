import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { installRenderProbe } from './m0-r1-render-probe.mjs';
import { root, walk } from './lib.mjs';

const { values } = parseArgs({ options: {
  base: { type: 'string' }, candidate: { type: 'string' }, historical: { type: 'string' }, rounds: { type: 'string' },
  channel: { type: 'string' }, output: { type: 'string' }, profiles: { type: 'boolean' }, resume: { type: 'boolean' },
  'accept-runner-change': { type: 'boolean' }, 'after-v07': { type: 'boolean' }, 'low-power-gpu': { type: 'boolean' },
} });
const revisions = (values['after-v07'] ? [
  { label: 'm0', hash: 'd3cfcb6e0b4ce06fddc7de651c5ba9a14abe8750', location: values.historical ?? '../vox-15-m0' },
  { label: 'v06', hash: '623d1cca482a85764b255eb872544cef087c30df', location: values.base ?? '../vox-15-v06' },
  { label: 'v07', hash: 'de2377e13e65f408c20b0e80b7dac939940d1fbe', location: values.candidate ?? '../vox-15-v07' },
] : [
  { label: 'm0', hash: 'd3cfcb6e0b4ce06fddc7de651c5ba9a14abe8750', location: values.base ?? '../m0-r1-base' },
  { label: 'v06', hash: '623d1cca482a85764b255eb872544cef087c30df', location: values.candidate ?? '../m0-r1-v06' },
]).map(revision => ({ ...revision, location: path.resolve(root, revision.location) }));
const rounds = Number(values.rounds ?? 100);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
const output = path.resolve(root, values.output ?? (values['after-v07'] ? 'artifacts/vox-15' : 'artifacts/m0-r1'));
mkdirSync(output, { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const assetPaths = { models: 'characters/black-gold-knight.json', relay: 'assets/studio-owl.json' };
const directories = { models: 'character', relay: 'asset-game' };
const cases = [1, 4, 16].flatMap(count => ['shared', 'unique'].map(mode => ({ type: 'models', count, mode, key: `${mode}-${count}` })));
cases.push({ type: 'relay', key: 'owl' });
const profileCases = cases.filter(scenario => ['owl', 'shared-16', 'unique-16'].includes(scenario.key));
const scenarios = values.profiles || values['after-v07'] ? profileCases : cases;
const files = revision => Object.fromEntries(walk(revision).map(file => [
  path.relative(revision, file).split(path.sep).join('/'), sha(readFileSync(file)),
]));
const writeJson = (name, value) => writeFileSync(path.join(output, name), JSON.stringify(value, null, 2) + '\n');
const writeGzip = (name, value) => writeFileSync(path.join(output, name), gzipSync(Buffer.from(JSON.stringify(value))));

function assertCheckout(revision) {
  const git = (...args) => execFileSync('git', args, { cwd: revision.location, encoding: 'utf8' }).trim();
  assert.equal(git('rev-parse', 'HEAD'), revision.hash);
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
  const lockHash = sha(readFileSync(path.join(revision.location, 'package-lock.json')));
  const applications = Object.fromEntries(Object.entries(directories).map(([name, directory]) => {
    const dist = path.join(revision.location, 'examples', directory, 'dist');
    const asset = readFileSync(path.join(dist, assetPaths[name]));
    assert.ok(readdirSync(path.join(dist, 'assets')).some(file => file.endsWith('.js.map')), 'Build with --sourcemap hidden');
    return [name, { assetHash: sha(asset), files: files(dist) }];
  }));
  return { label: revision.label, hash: revision.hash, lockHash, applications };
}
const manifest = revisions.map(assertCheckout);
for (const revision of manifest.slice(1)) {
  assert.equal(revision.lockHash, manifest[0].lockHash);
  for (const name of Object.keys(directories)) assert.equal(revision.applications[name].assetHash, manifest[0].applications[name].assetHash);
}
const asset = name => readFileSync(path.join(revisions[0].location, 'examples', directories[name], 'dist', assetPaths[name]));
const fixtures = (await import(pathToFileURL(path.join(revisions[0].location, 'scripts/benchmark-models.mjs')).href)).modelFixtures(asset('models'));
const owl = { name: 'studio-owl.json', mimeType: 'application/json', buffer: asset('relay') };
const expectedGeometry = '77199d58828466a1f28aeafc4a646eff33f3df22ec855a1fbfc48841417cc13f';
const expectedColors = new Map([[fixtures.variants[0].hash, '41c363b6039ce4351d547edf1d8f491d66a0a1fec80ca7ce46fedb3b074d4011']]);

async function serve(revision, name) {
  const app = await preview({
    root: path.join(revision.location, 'examples', directories[name]), configFile: false, logLevel: 'silent',
    preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
  });
  return { app, url: `http://127.0.0.1:${app.httpServer.address().port}` };
}

async function profiler(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.startSampling', {
    samplingInterval: 8192, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true,
  });
  const trace = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline,v8,blink.user_timing,disabled-by-default-v8.gc', transferMode: 'ReturnAsStream',
  });
  await cdp.send('Profiler.start');
  return async label => {
    try {
      const { profile } = await cdp.send('Profiler.stop');
      const allocations = await cdp.send('HeapProfiler.stopSampling');
      await cdp.send('Tracing.end');
      const { stream } = await trace;
      const chunks = [];
      while (true) {
        const { data, base64Encoded, eof } = await cdp.send('IO.read', { handle: stream });
        chunks.push(Buffer.from(data, base64Encoded ? 'base64' : 'utf8'));
        if (eof) break;
      }
      await cdp.send('IO.close', { handle: stream });
      writeGzip(`${label}.cpuprofile.gz`, profile);
      writeGzip(`${label}.heapprofile.gz`, allocations.profile);
      writeFileSync(path.join(output, `${label}.trace.json.gz`), gzipSync(Buffer.concat(chunks)));
    } finally { await cdp.detach(); }
  };
}

function phases(events, start) {
  const task = Object.fromEntries(events.filter(event => event.task === start.task).map(event => [event.phase, event.at]));
  assert.ok(task['ready-render'] >= task.accepted, JSON.stringify(task));
  return task;
}

async function setupRelay(page, url) {
  await page.addInitScript(() => {
    document.addEventListener('change', event => {
      if (event.target.id !== 'asset-import') return;
      window.__m0Render.arm();
      document.querySelector('#game').focus();
      void window.__m0DriveRelay();
    }, { capture: true });
  });
  await page.exposeBinding('__m0DriveRelay', () => page.keyboard.press('ArrowUp'));
  await page.goto(`${url}/?game-test=1&replay-trace=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__relay?.state().sourceHash && window.__relay.state().ready);
  const events = [];
  let timeOrigin;
  for (let attempt = 0; attempt < 120; attempt++) {
    const batch = await page.evaluate(() => window.__relayTrace.drain());
    assert.equal(batch.dropped, 0);
    assert.ok(batch.longTasksSupported);
    events.push(...batch.events);
    timeOrigin = batch.timeOrigin;
    if (events.some(event => event.phase === 'ready-render')) break;
    // scene.isReady() can precede the render-loop trace by one frame.
    await delay(15);
  }
  const start = events.find(event => event.operation === 'startup');
  const startup = phases(events, start);
  const state = await page.evaluate(() => window.__relay.state());
  assert.equal(state.sourceHash, sha(owl.buffer));
  return { startup, timeOrigin, events, state };
}

async function relay(page, setup, diagnostic) {
  await page.evaluate(() => window.__relayTrace.drain());
  if (diagnostic) await page.evaluate(() => performance.mark('m0-operation-start'));
  await page.locator('#asset-import').setInputFiles(owl);
  const events = [];
  for (let attempt = 0; attempt < 120; attempt++) {
    const batch = await page.evaluate(() => window.__relayTrace.drain());
    assert.equal(batch.dropped, 0);
    events.push(...batch.events);
    if (events.some(event => event.phase === 'ready-render') && events.some(event => event.phase === 'input-rendered')) break;
    await delay(15);
  }
  const start = events.find(event => event.operation === 'import');
  assert.ok(start, JSON.stringify(events));
  const marks = phases(events, start);
  const input = events.find(event => event.operation === 'input');
  const rendered = events.find(event => event.task === input?.task && event.phase === 'input-rendered');
  assert.ok(rendered && input.code === 'ArrowUp', JSON.stringify(events));
  const cacheHit = Number.isFinite(marks['cache-hit']);
  const upload = await page.evaluate(({ from, to, frames }) => window.__m0Render.finish(from, to, frames),
    { from: marks.hashed, to: cacheHit ? marks['cache-hit'] : marks['template-created'], frames: cacheHit ? 0 : 12 });
  if (diagnostic) await page.evaluate(() => performance.mark('m0-operation-end'));
  if (cacheHit) {
    assert.equal(marks['template-created'], undefined);
    assert.equal(upload.bytes, 0);
    assert.equal(upload.firstVisibleAt, null);
  } else {
    assert.ok(upload.bytes > 0 && (upload.firstVisibleAt === null || upload.firstVisibleAt >= marks.accepted), JSON.stringify({ upload, marks }));
  }
  const state = await page.evaluate(() => window.__relay.state());
  for (const key of ['sourceHash', 'meshes', 'nodes', 'materials', 'geometries']) assert.equal(state[key], setup.state[key]);
  assert.equal(state.instances, 3);
  assert.equal(state.geometryShared, true);
  return { marks, input, rendered, upload, cacheHit, timeOrigin: setup.timeOrigin, events,
    timings: {
      ready: marks['ready-render'] - marks.start, input: rendered.at - input.eventAt,
      inputQueue: input.at - input.eventAt, firstVisible: upload.firstVisibleAt === null ? null : upload.firstVisibleAt - marks.start,
      accepted: marks.accepted - marks.start, fileRead: marks['file-read'] - marks.start,
      parse: cacheHit ? null : marks.validated - marks.decoded, compile: cacheHit ? null : marks.compiled - marks.validated,
      hash: marks.hashed - (cacheHit ? marks['file-read'] : marks.compiled),
      template: cacheHit ? null : marks['template-created'] - marks.hashed,
      glUpload: upload.submitMs,
    }, queuedBeforeAccept: input.eventAt >= marks.start && input.eventAt <= marks.accepted,
  };
}

async function setupModels(page, url) {
  await page.goto(`${url}/?model-benchmark=batch`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__voxkeraModelBatch !== undefined);
  await page.exposeBinding('__voxkeraDriveInput', () => page.keyboard.press('KeyD'));
  await page.evaluate(async texts => {
    const drive = window.__voxkeraDriveInput;
    window.__voxkeraDriveInput = () => { window.__m0Render.arm(); return drive(); };
    await window.__voxkeraModelBatch.setSources(texts);
  }, fixtures.variants.map(value => value.text));
}

async function models(page, scenario, verify, diagnostic) {
  const { batch, upload, timeOrigin } = await page.evaluate(async ({ count, mode, verify, diagnostic }) => {
    if (diagnostic) performance.mark('m0-operation-start');
    const batch = await window.__voxkeraModelBatch.run(count, mode, verify);
    if (diagnostic) performance.mark('m0-operation-end');
    return { batch, upload: await window.__m0Render.finish(batch.compiledAt, batch.acceptedAt), timeOrigin: performance.timeOrigin };
  }, { ...scenario, verify, diagnostic });
  const unique = scenario.mode === 'shared' ? 1 : scenario.count;
  const expected = fixtures.variants.slice(0, unique).map(({ hash, bytes }) => ({ hash, bytes }));
  assert.deepEqual(batch.jobs.map(({ hash, bytes }) => ({ hash, bytes })), expected);
  assert.deepEqual(batch.liveInstances, unique === 1 ? [scenario.count] : Array(unique).fill(1));
  assert.equal(batch.models.length, scenario.count);
  assert.equal(batch.remainingInstances, 0);
  assert.deepEqual(batch.afterDisposal, batch.baseline);
  for (const model of batch.models) assert.equal(model.activeMeshes, model.geometries);
  assert.ok(upload.bytes > 0, JSON.stringify(upload));
  if (upload.firstVisibleAt !== null || !values['after-v07']) {
    assert.ok(upload.firstVisibleAt >= batch.acceptedAt, JSON.stringify(upload));
  }
  assert.equal(batch.output.geometryBytes, upload.bytes, 'WebGL geometry bytes differ from Babylon stats');
  if (verify) {
    for (const [index, fingerprints] of batch.fingerprints.entries()) {
      assert.equal(fingerprints.geometry, expectedGeometry);
      const hash = expected[index].hash;
      if (!expectedColors.has(hash)) expectedColors.set(hash, fingerprints.color);
      assert.equal(fingerprints.color, expectedColors.get(hash));
    }
    assert.equal(new Set(batch.fingerprints.map(item => item.color)).size, unique);
  }
  const { input } = batch.load;
  assert.ok(input?.renderedAt >= input?.handledAt, JSON.stringify(batch.load));
  const queuedBeforeAccept = input.at >= batch.startedAt && input.at <= batch.acceptedAt;
  if (scenario.key === 'unique-16') assert.ok(queuedBeforeAccept, 'Input must arrive during the unique model batch');
  const sum = name => batch.jobs.reduce((value, job) => value + job.timing[name], 0);
  const timings = { ready: batch.readyRenderAt - batch.startedAt, input: input.renderedAt - input.at,
    inputQueue: input.handledAt - input.at,
    firstVisible: upload.firstVisibleAt === null ? null : upload.firstVisibleAt - batch.startedAt,
    accepted: batch.acceptedAt - batch.startedAt, compile: batch.compiledAt - batch.startedAt,
    clone: sum('cloneMs'), meshing: sum('meshingMs'), partition: sum('partitionMs'),
    submit: sum('submitMs'), instantiate: batch.acceptedAt - batch.templatesReadyAt, glUpload: upload.submitMs };
  return { batch, upload, timeOrigin, timings, queuedBeforeAccept };
}

async function replay(browser, revision, scenario, url, round, diagnostic) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
  const errors = [];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure()?.errorText}`));
    await page.addInitScript(installRenderProbe);
    const setup = scenario.type === 'models' ? await setupModels(page, url) : await setupRelay(page, url);
    const stopProfile = diagnostic ? await profiler(page) : undefined;
    const samples = [];
    for (const temperature of ['cold', 'warm']) {
      const result = scenario.type === 'models'
        ? await models(page, scenario, round === 1 && !diagnostic, diagnostic)
        : await relay(page, setup, diagnostic);
      assert.deepEqual(errors, []);
      samples.push({ revision: revision.label, round, scenario: scenario.key, temperature, ...result,
        ...(temperature === 'cold' && setup ? { startup: setup.startup, startupEvents: setup.events } : {}) });
    }
    if (scenario.type === 'relay') await page.evaluate(() => window.__relay.dispose());
    await stopProfile?.(`${revision.label}-${scenario.key}`);
    return samples;
  } finally { await context.close(); }
}

const rawPath = path.join(output, values.profiles ? 'profile-operations.ndjson' : 'operations.ndjson');
const previousRows = (values.resume && existsSync(rawPath) ? readFileSync(rawPath, 'utf8').trim().split('\n').filter(Boolean) : [])
  .map(line => JSON.parse(line));
const completed = new Set(previousRows.map(row => `${row.round}:${row.revision}:${row.scenario}`));
if (!values.resume) writeFileSync(rawPath, '');
const servers = new Map();
let browser;
try {
  for (const revision of revisions) {
    for (const name of Object.keys(directories)) {
      servers.set(`${revision.label}:${name}`, await serve(revision, name));
    }
  }
  const browserArgs = values['low-power-gpu'] ? ['--force_low_power_gpu'] : [];
  browser = await chromium.launch({ channel: values.channel ?? 'msedge', headless: true, args: browserArgs });
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  await cdp.detach();
  const environment = { browser: browser.version(), channel: values.channel ?? 'msedge', renderer: gpu.auxAttributes?.glRenderer,
    cpu: os.cpus()[0].model, os: os.version(), node: process.version, viewport: [1280, 800], dpr: 1 };
  const lock = { manifest, environment, ...(browserArgs.length ? { browserArgs } : {}),
    scenarios: scenarios.map(scenario => scenario.key), runner: Object.fromEntries(['probe-m0-r1.mjs', 'm0-r1-render-probe.mjs']
    .map(name => [name, sha(readFileSync(new URL(name, import.meta.url)))])) };
  const manifestName = values.profiles ? 'profile-manifest.json' : 'manifest.json';
  if (values.resume) {
    const previous = JSON.parse(readFileSync(path.join(output, manifestName), 'utf8'));
    assert.deepEqual(previous.manifest, lock.manifest);
    assert.deepEqual(previous.environment, lock.environment);
    assert.equal(previous.runner['m0-r1-render-probe.mjs'], lock.runner['m0-r1-render-probe.mjs']);
    if (!values['accept-runner-change']) assert.deepEqual(previous.runner, lock.runner);
    else if (previous.runner['probe-m0-r1.mjs'] !== lock.runner['probe-m0-r1.mjs']) {
      writeJson(manifestName, { ...lock, resumedFrom: [...previous.resumedFrom ?? [],
        { operations: previousRows.length, runner: previous.runner }] });
    }
  } else writeJson(manifestName, lock);
  // Give each revision each position across the rounds, using the same case for the whole group.
  for (let round = 1; round <= (values.profiles ? 1 : rounds); round++) {
    let measured = false;
    const shift = revisions.length === 2 ? 0 : (round - 1) % revisions.length;
    const rotated = [...revisions.slice(shift), ...revisions.slice(0, shift)];
    for (let index = 0; index < scenarios.length; index++) {
      const scenario = scenarios[(index + round - 1) % scenarios.length];
      const order = (round + index) % 2 ? rotated : rotated.toReversed();
      for (const revision of order) {
        if (completed.has(`${round}:${revision.label}:${scenario.key}`)) continue;
        const { url } = servers.get(`${revision.label}:${scenario.type}`);
        const rows = await replay(browser, revision, scenario, url, round, Boolean(values.profiles));
        appendFileSync(rawPath, rows.map(row => JSON.stringify(row) + '\n').join(''));
        measured = true;
      }
    }
    if (measured) console.log(`${values['after-v07'] ? 'VOX-15' : 'M0-R1'} ${values.profiles ? 'profiles' : 'timing'} round ${round}/${values.profiles ? 1 : rounds}`);
  }
} finally {
  await browser?.close();
  await Promise.all([...servers.values()].map(({ app }) => new Promise(resolve => app.httpServer.close(resolve))));
}
