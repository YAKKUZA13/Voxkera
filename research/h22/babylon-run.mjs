import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, 'build-only': { type: 'boolean' }, channel: { type: 'string' },
  size: { type: 'string' }, family: { type: 'string' }, blocks: { type: 'string' },
  'dwell-ms': { type: 'string' }, output: { type: 'string' },
} });
const modes = ['lazy-stock', 'demand-async', 'eager-async', 'bounded-async'];
const validSizes = [8, 32];
const validFamilies = ['repeat', 'unique'];
const size = values.size === undefined ? undefined : Number(values.size);
const settings = {
  protocol: 'H22-babylon-webgl-fixture-v1', mode: values.smoke ? 'smoke' : 'exploratory',
  sizes: size === undefined ? values.smoke ? [8] : validSizes : [size],
  families: values.family === undefined ? validFamilies : [values.family],
  blocks: Number(values.blocks ?? (values.smoke ? 1 : 7)),
  dwellMs: Number(values['dwell-ms'] ?? (values.smoke ? 420 : 950)),
  cadenceMs: 95, concurrency: 4, inputIntervalMs: 24,
  viewport: { width: 800, height: 480 },
};
assert.ok(settings.sizes.every(value => validSizes.includes(value)), '--size must be 8 or 32');
assert.ok(settings.families.every(family => validFamilies.includes(family)), '--family must be repeat or unique');
assert.ok(Number.isInteger(settings.blocks) && settings.blocks >= 1 && settings.blocks <= 32);
assert.ok(Number.isInteger(settings.dwellMs) && settings.dwellMs >= 400 && settings.dwellMs <= 10000);

const folder = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const destination = path.resolve(root, values.output ?? 'artifacts/research/h22/babylon');
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, settings.mode + '-'));
const outDir = path.join(out, 'dist');
const channel = values.channel ?? (process.platform === 'win32' ? 'msedge' : undefined);
const trace = path.join(out, 'trials.ndjson');
const git = (...arguments_) => execFileSync('git', arguments_, { cwd: root, encoding: 'utf8' }).trim();
const digest = data => createHash('sha256').update(data).digest('hex');
const sha = filename => digest(readFileSync(filename));
const packages = name => JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8')).version;
const revision = git('rev-parse', 'HEAD');
let activePowerScheme = null;
if (process.platform === 'win32') {
  try {
    activePowerScheme = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).trim()
      .match(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\s+\([^)]+\)/i)?.[0] ?? null;
  } catch {
    // The addressable browser and driver evidence still identifies the trial.
  }
}
const environment = {
  study: 'H22', revision, dirtyWorkingTree: git('status', '--short'), node: process.version,
  cpu: os.cpus()[0].model.trim(), logicalCpus: os.availableParallelism(), os: os.version(), osRelease: os.release(),
  activePowerScheme, playwright: packages('playwright'), babylon: packages('@babylonjs/core'),
  channel: channel ?? 'playwright', headless: true, dpr: 1, viewport: settings.viewport,
  sources: Object.fromEntries(['babylon.html', 'babylon-page.mjs', 'babylon-run.mjs'].map(file => [file, sha(path.join(folder, file))])),
  lockfileSha256: sha(path.join(root, 'package-lock.json')),
};

await build({ root: folder, configFile: false, base: './', logLevel: 'error',
  build: { outDir, emptyOutDir: false, rollupOptions: { input: path.join(folder, 'babylon.html') } },
});
const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
environment.build = Object.fromEntries(files.map(file => [path.relative(outDir, file).split(path.sep).join('/'), sha(file)]));
writeFileSync(path.join(out, 'config.json'), JSON.stringify({ ...settings, modes }, null, 2) + '\n');
writeFileSync(path.join(out, 'environment.json'), JSON.stringify(environment, null, 2) + '\n');
if (values['build-only']) {
  console.log(out, { built: files.length });
  process.exit(0);
}

const server = await preview({
  root: folder, configFile: false, logLevel: 'silent', build: { outDir },
  preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
});
const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/babylon.html';
let browser, environmentId, loss;
const trials = [];

function statistics(input) {
  const values = input.filter(Number.isFinite).toSorted((a, b) => a - b);
  if (!values.length) return null;
  const p = q => values[Math.ceil(values.length * q) - 1];
  return { n: values.length, p50: p(.5), p95: p(.95), p99: p(.99), max: values.at(-1) };
}

function metrics(rows, phase) {
  const hot = rows.flatMap(row => row.timings[phase]);
  const frames = rows.flatMap(row => row.timings.frames.filter(frame => frame.phase === phase));
  const inputs = rows.flatMap(row => row.timings.inputs.filter(input => input.phase === phase));
  return {
    requestToDrawSubmitMs: statistics(hot.map(task => task.drawSubmitAt - task.requestAt)),
    requestToReadyObservedMs: statistics(hot.map(task => Math.max(0, task.readyAt - task.requestAt))),
    requestToPrepareAvailableMs: statistics(hot.map(task => task.prepareAvailableAt - task.requestAt)),
    frameIntervalMs: statistics(frames.map(frame => frame.intervalMs)),
    renderCallMs: statistics(frames.map(frame => frame.renderMs)),
    inputToHandlerMs: statistics(inputs.map(input => input.handlerAt - input.eventAt)),
    inputToDrawSubmitMs: statistics(inputs.filter(input => input.markerObserved).map(input => input.drawSubmitAt - input.eventAt)),
    inputEvents: inputs.length,
  };
}

function paired(baseline, candidate, phase) {
  const byBlock = new Map(baseline.map(row => [row.block, row]));
  const ratios = [];
  for (const row of candidate) {
    const control = byBlock.get(row.block);
    if (!control) continue;
    const a = metrics([control], phase).requestToDrawSubmitMs?.p95;
    const b = metrics([row], phase).requestToDrawSubmitMs?.p95;
    if (a > 0 && b > 0) ratios.push(a / b);
  }
  return { ratios, median: statistics(ratios)?.p50 ?? null, faster: ratios.filter(ratio => ratio > 1).length };
}

function summary() {
  const groups = settings.sizes.flatMap(size => settings.families.map(family => {
    const all = trials.filter(row => row.size === size && row.family === family);
    const baseline = all.filter(row => row.variant === 'lazy-stock' && row.outcome === 'completed');
    return { size, family, variants: modes.map(variant => {
      const outcomes = all.filter(row => row.variant === variant);
      const rows = outcomes.filter(row => row.outcome === 'completed');
      return { variant,
        failed: outcomes.filter(row => row.outcome === 'failed').length,
        unsupported: outcomes.filter(row => row.outcome === 'unsupported').length,
        completed: rows.length, startupMs: statistics(rows.map(row => row.setup.startupMs)),
        extraPrewarmMs: statistics(rows.map(row => row.setup.extraPrewarmMs)),
        cold: metrics(rows, 'cold'), warm: metrics(rows, 'warm'),
        pairedColdDrawP95: paired(baseline, rows, 'cold'), pairedWarmDrawP95: paired(baseline, rows, 'warm'),
        checks: rows.reduce((sum, row) => sum + row.correctness.checked, 0),
        effectObjects: rows.map(row => row.correctness.firstDrawEffects), logicalPipelineBytes: null,
      };
    }) };
  }));
  return {
    study: 'H22', renderer: 'Babylon Engine/WebGL2', settings, groups, loss,
    limitations: [
      'First draw is observed at Babylon scene.render return after that specific mesh drew. GPU execution/display presentation is not included.',
      'Readback occurs after both timing phases; the same materials are replayed through the original scene to check their visible and hidden states.',
      'Cold is first exposure on a fresh WebGL context; the base marker draws after an explicit prewarm. Browser shader blobs and driver caches are not cleared.',
      'Force compilation is the public Babylon material readiness Promise; observer readiness is a browser-visible bound, not exact driver compiler duration.',
      'The material signature workload uses stock clip-plane defines and a synthetic scene. Copper Relay uses the same Engine and StandardMaterial classes.',
    ],
  };
}

async function input(page, cdp, phase) {
  const indicator = await page.waitForFunction(target => {
    const current = window.h22BabylonPhase;
    return current === target || current === 'done' || (target === 'cold' && current === 'warm');
  }, phase, { polling: 15, timeout: 15_000 });
  await indicator.dispose();
  if (!await page.evaluate(target => window.h22BabylonPhase === target, phase)) return null;
  const start = performance.now(), offered = [], completion = [];
  const count = Math.floor((settings.dwellMs - 90) / settings.inputIntervalMs);
  for (let index = 0; index < count; index++) {
    await delay(Math.max(0, start + index * settings.inputIntervalMs - performance.now()));
    const right = index % 2 === 0;
    const options = { code: right ? 'KeyD' : 'KeyA', key: right ? 'd' : 'a', windowsVirtualKeyCode: right ? 68 : 65 };
    offered.push({ code: options.code, sentAfterMs: performance.now() - start });
    completion.push(Promise.allSettled([
      cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...options }),
      cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...options }),
    ]));
  }
  const rejected = (await Promise.all(completion)).flat().filter(result => result.status === 'rejected');
  if (rejected.length) throw rejected[0].reason;
  return { phase, offered };
}

async function run(size, family, block, variant, order) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  const errors = [];
  let timeout;
  const base = { study: 'H22', revision, environmentId, scenario: family, family, seed: null, size, block, variant,
    trial: order, phase: 'cold-and-warm' };
  try {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => typeof window.runH22Babylon === 'function');
    await page.locator('#scene').focus();
    const cdp = await context.newCDPSession(page);
    const workload = page.evaluate(options => window.runH22Babylon(options), { ...settings, size, family, mode: variant });
    const driving = (async () => [await input(page, cdp, 'cold'), await input(page, cdp, 'warm')])();
    const [result, offeredInput] = await Promise.race([
      Promise.all([workload, driving]),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Trial timed out')), 45_000); }),
    ]);
    if (result.outcome === 'completed') {
      const hasInput = ['cold', 'warm'].every(phase =>
        result.timings.inputs.some(event => event.phase === phase && event.markerObserved));
      const problems = hasInput ? errors : ['Trusted input draw missing in at least one phase', ...errors];
      if (problems.length) {
        result.outcome = 'failed';
        result.correctness.passed = false;
        result.correctness.errors.push(...problems);
      }
    }
    return { ...base, ...result, offeredInput };
  } catch (error) {
    return { ...base, outcome: 'failed', reason: String(error), pageErrors: errors };
  } finally { clearTimeout(timeout); await context.close(); }
}

try {
  browser = await chromium.launch({ channel, headless: true });
  const cdp = await browser.newBrowserCDPSession();
  try {
    const system = await cdp.send('SystemInfo.getInfo');
    environment.browser = browser.version();
    environment.gpu = system.gpu.devices.map(({ vendorId, deviceId, vendorString, deviceString, driverVersion }) =>
      ({ vendorId, deviceId, vendorString, deviceString, driverVersion }));
    environment.gpuFeatureStatus = system.gpu.featureStatus;
    environmentId = digest(JSON.stringify(environment));
  } finally { await cdp.detach(); }
  writeFileSync(path.join(out, 'environment.json'), JSON.stringify({ ...environment, environmentId }, null, 2) + '\n');

  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await page.waitForFunction(() => typeof window.h22BabylonLoseContext === 'function');
    loss = await page.evaluate(() => window.h22BabylonLoseContext())
      .catch(error => ({ outcome: 'failed', reason: String(error) }));
  } finally { await context.close(); }
  writeFileSync(path.join(out, 'correctness.json'), JSON.stringify({ loss }, null, 2) + '\n');

  for (let block = 1; block <= settings.blocks; block++) {
    for (const size of settings.sizes) {
      for (const family of settings.families) {
        const shift = (block - 1) % modes.length;
        const order = [...modes.slice(shift), ...modes.slice(0, shift)];
        for (const [index, variant] of order.entries()) {
          const result = await run(size, family, block, variant, index + 1);
          trials.push(result);
          appendFileSync(trace, JSON.stringify(result) + '\n');
        }
      }
    }
    writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary(), null, 2) + '\n');
  }
  const failures = trials.filter(row => row.outcome === 'failed');
  for (const row of failures.slice(0, 8)) {
    console.error(row.family, row.size, row.variant, row.reason ?? { errors: row.correctness.errors,
      mismatch: row.correctness.mismatches[0], matches: row.correctness.checked });
  }
  console.log(out, { completed: trials.filter(row => row.outcome === 'completed').length,
    failed: failures.length, unsupported: trials.filter(row => row.outcome === 'unsupported').length, loss: loss.outcome });
  if (failures.length || loss.outcome === 'failed') process.exitCode = 1;
  else if (!trials.some(row => row.outcome === 'completed')) process.exitCode = 2;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
