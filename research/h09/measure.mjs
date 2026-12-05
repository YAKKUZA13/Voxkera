import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('.', import.meta.url));
const options = process.argv.slice(2);
const option = (name, fallback) => options.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = options.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h09');
const channel = option('browser', 'msedge');
const repeats = Number(option('repeats', smoke ? 1 : 3));
const durationMs = Number(option('seconds', smoke ? 2 : 6)) * 1000;
const fixed = option('steps', '').split(',').filter(Boolean).map(Number);
const hzValues = smoke ? [10, 120] : [10, 30, 60, 120];
const viewport = { width: 900, height: 520 };
if (!/^[a-z0-9-]+$/u.test(tag) || !Number.isInteger(repeats) || repeats < 1 ||
    !Number.isInteger(durationMs / 1000) || durationMs < 2000 ||
    (fixed.length && (fixed.length !== 2 || !fixed.every(value => Number.isInteger(value) && value > 0) || fixed[0] >= fixed[1]))) {
  throw new Error('Invalid H09 options');
}
const out = join(root, 'artifacts', tag);
const hash = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(root, 'dist', 'build.json'));
const build = JSON.parse(buildBytes);
const files = new Map(await Promise.all(Object.entries(build.files).map(async ([name, info]) => {
  const data = await readFile(join(root, 'dist', name));
  assert.equal(hash(data), info.sha256, name);
  assert.equal(data.length, info.bytes, name);
  return [`/${name}`, data];
})));
const { fillLane, CELLS } = await import('./dist/src/kernel.js');
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(out);
await writeFile(join(out, 'build.json'), buildBytes);
const record = row => appendFile(join(out, 'trials.ndjson'), JSON.stringify(row) + '\n');

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store',
};
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const data = files.get(path);
  if (!data) return response.writeHead(path === '/favicon.ico' ? 204 : 404, headers).end();
  response.writeHead(200, {
    ...headers, 'Content-Type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(data);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const url = `http://127.0.0.1:${server.address().port}/index.html`;

function startGpuSampler() {
  const samples = [];
  if (platform() !== 'win32') return { samples, close() {}, error: () => 'Windows GPU Engine counters unavailable' };
  const powershell = join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child = spawn(powershell, ['-NoProfile', '-File', join(root, 'gpu-engines.ps1')], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let error;
  child.on('error', failure => { error = String(failure); });
  child.stderr.setEncoding('utf8').on('data', data => { error = (error ?? '') + data; });
  child.on('exit', code => { if (code && !error) error = `GPU sampler exited ${code}`; });
  const reader = createInterface({ input: child.stdout });
  reader.on('line', line => {
    try { samples.push(JSON.parse(line)); }
    catch (failure) { error = String(failure); }
  });
  return { samples, close() { child.kill(); reader.close(); }, error: () => error ?? null };
}

function random(seed) {
  let state = seed | 0;
  return limit => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

function shuffle(items, seed) {
  const result = items.slice();
  const next = random(seed);
  for (let index = result.length - 1; index > 0; index--) {
    const other = next(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

function waitUntil(epoch) {
  return delay(Math.max(0, epoch - Date.now()));
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(values.length / 2)];
}

async function makePage(browser) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  let activeWorkers = 0;
  let peakWorkers = 0;
  page.on('worker', worker => {
    activeWorkers++;
    peakWorkers = Math.max(peakWorkers, activeWorkers);
    worker.once('close', () => { activeWorkers--; });
  });
  page.on('pageerror', error => errors.push(error.message));
  try {
    const response = await page.goto(url);
    assert.ok(response?.ok());
    assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
    assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
    const call = (name, ...args) => page.evaluate(({ name, args }) => globalThis.h09[name](...args), { name, args });
    return { context, page, call, errors, workerPeak: () => peakWorkers };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function pilot(browser) {
  const { page, call, context } = await makePage(browser);
  try {
    const measurements = await call('calibrate', [256, 512, 1024, 1536, 2048, 4096, 8192, 12288, 16384]);
    const calibrated = measurements.map(row => ({ ...row, medianMs: median(row.durations) }));
    const tiers = fixed.length ? fixed : [9, 55].map(target => calibrated.reduce((best, row) =>
      Math.abs(Math.log(row.medianMs / target)) < Math.abs(Math.log(best.medianMs / target)) ? row : best).steps);
    assert.ok(tiers[1] > tiers[0], 'Calibration did not bracket two distinct loads');
    const webgpu = await call('prepare', 'webgpu', tiers[0]);
    await page.screenshot({ path: join(out, 'scene.png') });
    return { calibrated, tiers, webgpu };
  } finally {
    await context.close();
  }
}

async function processes(system) {
  const { processInfo } = await system.send('SystemInfo.getProcessInfo');
  return processInfo.map(({ id, type, cpuTime }) => ({ id, type, cpuTime }));
}

async function trial(browser, system, sampler, config) {
  const { context, page, call, errors, workerPeak } = await makePage(browser);
  let watchdog;
  try {
    const session = await context.newCDPSession(page);
    const ready = await call('prepare', config.mode, config.iterations);
    assert.ok(!ready.unsupported, 'The pilot supported a backend that later became unavailable');
    await page.bringToFront();
    const rect = await page.locator('canvas').boundingBox();
    assert.ok(rect);
    const point = { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
    const before = await processes(system);
    const cpuStart = Date.now();
    const epoch = cpuStart + 340;
    const measuring = call('measure', { epoch, hz: config.hz, iterations: config.iterations, durationMs });
    const inputPlan = [];
    const next = random(0x3497 + config.repetition * 97);
    for (let t = 145 + next(80); t < durationMs - 250; t += 159 + next(100)) inputPlan.push(t);
    const sent = inputPlan.map(async offset => {
      await waitUntil(epoch + offset);
      const time = Date.now();
      await session.send('Input.dispatchMouseEvent', {
        type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1, timestamp: time / 1000,
      });
      await session.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1,
      });
      return [offset, time - epoch];
    });
    const [data, dispatches] = await Promise.race([
      Promise.all([measuring, Promise.all(sent)]),
      new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error('H09 trial watchdog')), durationMs + 12000); }),
    ]);
    const after = await processes(system);
    const cpuStop = Date.now();
    const pids = new Set([...before, ...after].map(row => row.id));
    const gpuSamples = sampler.samples.filter(row => row.epoch >= epoch + 1000 && row.epoch <= epoch + durationMs)
      .map(row => ({ elapsedMs: row.epoch - epoch, totalInstances: row.rows.length,
        engines: row.rows.filter(item => pids.has(item[0])) }));
    assert.deepEqual(errors, []);
    assert.equal(data.inputs.length, inputPlan.length, `${config.mode}: input event count`);
    assert.ok(data.inputs.every((input, index) => input[2] !== null && Math.abs(input[0] - dispatches[index][1]) < 3),
      `${config.mode}: input event timestamps or responses did not match`);
    assert.ok(data.frames.length > 10 && (data.ticks.length === 0) === (config.mode === 'idle'));
    return { ...config, ...data, ready, dispatches, cpu: { before, after, windowMs: cpuStop - cpuStart },
      gpuSamples, workers: workerPeak() };
  } finally {
    clearTimeout(watchdog);
    await context.close();
  }
}

function verifyReference(trials) {
  const data = new Float64Array(CELLS);
  const known = new Map();
  function compute(version, iterations) {
    const key = `${iterations}/${version}`;
    if (!known.has(key)) {
      const hashes = [fillLane(data, 0, version, iterations), fillLane(data, 1, version, iterations)];
      known.set(key, { hashes, cells: [0, 31, 1024, 2047].map(index => data[index]) });
    }
    return known.get(key);
  }
  for (const trial of trials) {
    for (const gate of trial.ready.gate ?? []) {
      assert.deepEqual({ hashes: gate.hashes, cells: gate.cells }, compute(gate.version, gate.iterations));
    }
    for (const [version, , , left, right] of trial.ticks) {
      assert.deepEqual([left, right], compute(version, trial.iterations).hashes, `reference mismatch at ${trial.mode}/${trial.hz}/${version}`);
    }
  }
  return [...known].map(([key, result]) => [key, result.hashes, result.cells]);
}

let browser;
let sampler;
try {
  const started = Date.now();
  browser = await chromium.launch({ channel, headless: true });
  const system = await browser.newBrowserCDPSession();
  const gpuInfo = (await system.send('SystemInfo.getInfo')).gpu;
  const source = ['index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'build.mjs', 'measure.mjs', 'gpu-engines.ps1',
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`)];
  const sourceSha256 = Object.fromEntries(await Promise.all(source.sort().map(async name => [name, hash(await readFile(join(root, name)))])));
  const setup = await pilot(browser);
  const modes = ['main', 'worker', 'arv'];
  if (!setup.webgpu.unsupported) modes.push('webgpu');
  const matrix = [{ mode: 'idle', tier: 'idle', hz: 0, iterations: 0 },
    ...setup.tiers.flatMap((iterations, tier) => hzValues.flatMap(hz =>
      modes.map(mode => ({ mode, tier: ['light', 'heavy'][tier], hz, iterations }))))];
  const order = Array.from({ length: repeats }, (_, index) => shuffle(matrix, 20261201 + index * 257));
  const env = {
    experiment: 'H09', startedAt: new Date(started).toISOString(), node: process.version,
    os: `${platform()} ${release()} ${process.arch}`, cpu: cpus()[0]?.model.trim(), logicalCpus: cpus().length, memoryBytes: totalmem(),
    browser: { channel, version: browser.version(), headless: true, renderer: gpuInfo.auxAttributes?.glRenderer,
      gpuDevices: gpuInfo.devices, features: gpuInfo.featureStatus },
    sourceSha256, buildSha256: hash(buildBytes), modes, setup, durationMs, viewport, hzValues, order, repeats, smoke,
  };
  await writeFile(join(out, 'environment.json'), JSON.stringify(env, null, 2) + '\n');
  console.log(`H09 pilot: ${setup.tiers.join('/')} iterations, WebGPU ${setup.webgpu.unsupported ?? JSON.stringify(setup.webgpu.gpu)}`);
  if (options.includes('--pilot')) {
    await record({ phase: 'pilot', setup });
  } else {
    sampler = startGpuSampler();
    const trials = [];
    for (const [rep, block] of order.entries()) {
      for (const [position, config] of block.entries()) {
        const data = await trial(browser, system, sampler, { ...config, repetition: rep + 1, position });
        await record({ phase: 'trial', ...data });
        trials.push(data);
        console.log(`H09 ${rep + 1}/${repeats} ${position + 1}/${block.length} ${config.mode}/${config.tier}/${config.hz}: ${data.frames.length} frames, ${data.ticks.length}/${data.planned} snapshots, ${data.inputs.length} inputs, ${data.gpuSamples.length} GPU samples`);
      }
    }
    const gpuError = sampler.error();
    sampler.close();
    sampler = undefined;
    const reference = verifyReference(trials);
    await record({ phase: 'audit', trials: trials.length, reference, gpuError });
    console.log(`H09 complete: ${trials.length} trials, ${reference.length} reference snapshots.`);
  }
} finally {
  sampler?.close();
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
