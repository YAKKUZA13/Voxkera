import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, channel: { type: 'string' }, software: { type: 'boolean' },
  size: { type: 'string' }, scenario: { type: 'string' }, blocks: { type: 'string' },
  'dwell-ms': { type: 'string' }, output: { type: 'string' },
} });
const modes = ['lazy-sync', 'lazy-async', 'lazy-async-uncached', 'eager-async', 'bounded-async', 'predictive-async'];
const boundedInteger = (name, fallback, min, max) => {
  const input = values[name] ?? String(fallback);
  assert.match(input, /^\d+$/u, name);
  const number = Number(input);
  assert.ok(number >= min && number <= max, name);
  return number;
};
const sizeOptions = [1, 8, 32, 128];
const scenarioOptions = ['known', 'unexpected'];
const settings = {
  protocol: 'H22-native-webgpu-fixture-v1',
  mode: values.smoke ? 'smoke' : 'exploratory',
  sizes: values.size ? [Number(values.size)] : values.smoke ? [8] : sizeOptions,
  scenarios: values.scenario ? [values.scenario] : values.smoke ? ['unexpected'] : scenarioOptions,
  blocks: boundedInteger('blocks', values.smoke ? 1 : 7, 1, 32),
  dwellMs: boundedInteger('dwell-ms', values.smoke ? 320 : 1450, 320, 10_000),
  cadenceMs: 80,
  inputIntervalMs: 24,
  concurrency: 4,
  viewport: { width: 800, height: 480 },
};
assert.ok(settings.sizes.every(size => sizeOptions.includes(size)), '--size must be 1, 8, 32 or 128');
assert.ok(settings.scenarios.every(scenario => scenarioOptions.includes(scenario)), '--scenario must be known or unexpected');

const folder = fileURLToPath(new URL('.', import.meta.url));
const root = fileURLToPath(new URL('../../', import.meta.url));
const destination = path.resolve(root, values.output ?? 'artifacts/research/h22');
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, settings.mode + '-'));
const trace = path.join(out, 'trials.ndjson');
const channel = values.channel ?? (process.platform === 'win32' ? 'msedge' : undefined);
const args = values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'] : [];
const fixtures = {
  '/': { name: 'index.html', type: 'text/html' },
  '/page.mjs': { name: 'page.mjs', type: 'text/javascript' },
};
const git = (...arguments_) => execFileSync('git', arguments_, { cwd: root, encoding: 'utf8' }).trim();
const sha = filename => createHash('sha256').update(readFileSync(filename)).digest('hex');
const revision = git('rev-parse', 'HEAD');
const environment = {
  study: 'H22', revision, dirtyWorkingTree: git('status', '--short'), node: process.version,
  cpu: os.cpus()[0].model.trim(), logicalCpus: os.availableParallelism(), os: os.version(),
  osRelease: os.release(), channel: channel ?? 'playwright', args, headless: true,
  dpr: 1, viewport: settings.viewport, requestedSoftwareRenderer: Boolean(values.software),
  files: Object.fromEntries(['index.html', 'run.mjs', 'page.mjs'].map(file => [file, sha(path.join(folder, file))])),
  lockfileSha256: sha(path.join(root, 'package-lock.json')),
};
const server = createServer((request, response) => {
  const asset = fixtures[request.url];
  if (!Object.hasOwn(fixtures, request.url)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'content-type': asset.type,
    'cache-control': 'no-store',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
  }).end(readFileSync(path.join(folder, asset.name)));
});
await new Promise((resolve, reject) => {
  server.once('error', reject).listen(0, '127.0.0.1', resolve);
});
const url = 'http://127.0.0.1:' + server.address().port + '/';
const allTrials = [];
let browser, support, lifecycle, environmentId;

function statistics(input) {
  const sorted = input.filter(Number.isFinite).toSorted((a, b) => a - b);
  if (!sorted.length) return null;
  const p = q => sorted[Math.ceil(sorted.length * q) - 1];
  return { n: sorted.length, p50: p(0.50), p95: p(0.95), p99: p(0.99), max: sorted.at(-1) };
}

function phases(rows, phase) {
  const activations = rows.flatMap(row => row.timings[phase]);
  const frames = rows.flatMap(row => row.timings.frameSamples.filter(frame => frame.phase === phase));
  const allInputs = rows.flatMap(row => row.timings.inputs.filter(input => input.phase === phase));
  const inputs = allInputs.filter(input => input.markerSubmitted && Number.isFinite(input.drawCompleteAt));
  return {
    requestToPipelineAvailableMs: statistics(activations.map(row => row.pipelineAvailableAt - row.requestAt)),
    requestToSubmitMs: statistics(activations.map(row => row.drawSubmitAt - row.requestAt)),
    requestToDrawCompleteMs: statistics(activations.map(row => row.drawCompleteAt - row.requestAt)),
    requestTimerSlipMs: statistics(activations.map(row => row.requestAt - row.scheduledAt)),
    frameIntervalMs: statistics(frames.map(frame => frame.intervalMs)),
    frameBudgetMisses: frames.filter(frame => frame.intervalMs > 1000 / 60).length,
    cpuFrameWorkMs: statistics(frames.map(frame => frame.cpuFrameWorkMs)),
    inputToHandlerMs: statistics(allInputs.map(input => input.handlerAt - input.eventAt)),
    inputToFrameSubmitMs: statistics(inputs.map(input => input.drawSubmitAt - input.eventAt)),
    inputToDrawCompleteMs: statistics(inputs.map(input => input.drawCompleteAt - input.eventAt)),
    inputEvents: allInputs.length,
    inputMarkerFrames: inputs.length,
  };
}

function pairedRatios(rows, baseline, phase) {
  const byBlock = new Map(baseline.map(row => [row.block, row]));
  const ratios = rows.flatMap(candidate => {
    const control = byBlock.get(candidate.block);
    if (!control) return [];
    const baselineP95 = phases([control], phase).requestToDrawCompleteMs?.p95;
    const candidateP95 = phases([candidate], phase).requestToDrawCompleteMs?.p95;
    return baselineP95 > 0 && candidateP95 > 0 ? [baselineP95 / candidateP95] : [];
  });
  return { ratios, fasterBlocks: ratios.filter(ratio => ratio > 1).length, medianRatio: statistics(ratios)?.p50 ?? null };
}

function summarize() {
  const configurations = [];
  for (const size of settings.sizes) {
    for (const scenario of settings.scenarios) {
      const trials = allTrials.filter(row => row.size === size && row.scenario === scenario);
      const baseline = trials.filter(row => row.variant === 'lazy-sync' && row.outcome === 'completed');
      const variants = modes.map(variant => {
        const outcomes = trials.filter(row => row.variant === variant);
        const completed = outcomes.filter(row => row.outcome === 'completed');
        return {
          variant, completed: completed.length,
          failed: outcomes.filter(row => row.outcome === 'failed').length,
          unsupported: outcomes.filter(row => row.outcome === 'unsupported').length,
          startupMs: statistics(completed.map(row => row.setup.startupMs)),
          extraStartupMs: statistics(completed.map(row => row.setup.extraStartupMs)),
          cold: phases(completed, 'cold'), warm: phases(completed, 'warm'),
          coldPairedDrawP95: pairedRatios(completed, baseline, 'cold'),
          warmPairedDrawP95: pairedRatios(completed, baseline, 'warm'),
          checks: completed.reduce((count, row) => count + row.correctness.cold.checked + row.correctness.warm.checked, 0),
          pipelineStarts: completed.map(row => row.stats.started), cacheHits: completed.map(row => row.stats.cacheHits),
          wastedPrewarm: completed.map(row => row.stats.wastedPrewarm),
          logicalGpuBytes: null,
        };
      });
      configurations.push({ size, scenario, variants });
    }
  }
  return {
    study: 'H22', mode: settings.mode, support, lifecycle, configurations,
    limitations: {
      inputDraw: 'A matching input marker is included in a submitted frame. Queue completion is not display presentation.',
      logicalGpuBytes: 'Pipeline memory is opaque. Creation and cache counts are recorded instead.',
      cold: 'Fresh page and device, with shader and fallback pipeline prepared. Driver caches are not reset, and policies intentionally prewarm variant descriptors.',
      correctness: 'Actual trial pipeline objects are read back outside timing. This renderer is a synthetic WebGPU fixture, separate from Babylon and Copper Relay.',
      graphicsTime: 'GPU queue completion is a latency observation and can include earlier work. It does not isolate a shader pass.',
    },
  };
}

async function probe(context, body) {
  const page = await context.newPage();
  try {
    await page.goto(url);
    return await body(page);
  } finally { await page.close(); }
}

async function drivePhase(page, cdp, phase) {
  const hasPhase = await page.waitForFunction(target => {
    const current = window.h22Phase;
    return current === target || current === 'done' || (target === 'cold' && current === 'warm');
  }, phase, { polling: 15, timeout: 15_000 });
  await hasPhase.dispose();
  if (!await page.evaluate(target => window.h22Phase === target, phase)) return null;

  // Schedule ingress by a monotonic driver clock so a stall in the measured
  // renderer does not slow down the offered input or change its event count.
  const start = performance.now();
  const events = [];
  const count = Math.floor((settings.dwellMs - 80) / settings.inputIntervalMs);
  const completed = [];
  for (let input = 0; input < count; input++) {
    await delay(Math.max(0, start + input * settings.inputIntervalMs - performance.now()));
    const right = input % 2 === 0;
    const key = right ? 'd' : 'a';
    const options = { code: right ? 'KeyD' : 'KeyA', key, windowsVirtualKeyCode: right ? 68 : 65 };
    events.push({ code: options.code, sentAfterMs: performance.now() - start });
    completed.push(Promise.allSettled([
      cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...options }),
      cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...options }),
    ]));
  }
  const rejected = (await Promise.all(completed)).flat().filter(result => result.status === 'rejected');
  if (rejected.length) throw rejected[0].reason;
  return { phase, events };
}
async function trial(size, scenario, block, variant, order) {
  const context = await browser.newContext({ viewport: settings.viewport, deviceScaleFactor: 1 });
  const errors = [];
  let timeout;
  const base = {
    study: 'H22', revision, environmentId, scenario, size, seed: null, block, trial: order, variant, phase: 'cold-and-warm',
  };
  try {
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.locator('#scene').focus();
    const running = page.evaluate(options => window.runH22(options), {
      mode: variant, size, scenario, cadenceMs: settings.cadenceMs, dwellMs: settings.dwellMs, concurrency: settings.concurrency,
    });
    const cdp = await context.newCDPSession(page);
    const driving = (async () => [await drivePhase(page, cdp, 'cold'), await drivePhase(page, cdp, 'warm')])();
    const [result, offeredInput] = await Promise.race([
      Promise.all([running, driving]),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Trial timed out')), 45_000); }),
    ]);
    const missingInput = result.outcome === 'completed' && ['cold', 'warm'].some(phase =>
      !result.timings.inputs.some(input => input.phase === phase && input.markerSubmitted && Number.isFinite(input.drawCompleteAt)));
    if (result.outcome === 'completed' && (missingInput || errors.length)) {
      result.outcome = 'failed';
      result.correctness.passed = false;
      result.correctness.errors.push(...errors, ...(missingInput ? ['No trusted input reached a completed frame in at least one phase'] : []));
    }
    return { ...base, ...result, offeredInput };
  } catch (error) {
    return { ...base, outcome: 'failed', reason: String(error), pageErrors: errors };
  } finally {
    clearTimeout(timeout);
    await context.close();
  }
}

try {
  browser = await chromium.launch({ channel, args, headless: true });
  const cdp = await browser.newBrowserCDPSession();
  try {
    const system = await cdp.send('SystemInfo.getInfo');
    environment.browser = browser.version();
    environment.gpu = system.gpu.devices.map(({ vendorId, deviceId, vendorString, deviceString, driverVersion }) =>
      ({ vendorId, deviceId, vendorString, deviceString, driverVersion }));
    environment.gpuFeatureStatus = system.gpu.featureStatus;
  } finally { await cdp.detach(); }
  environment.playwright = JSON.parse(readFileSync(path.join(root, 'node_modules/playwright/package.json'), 'utf8')).version;
  environmentId = createHash('sha256').update(JSON.stringify(environment)).digest('hex');
  writeFileSync(path.join(out, 'environment.json'), JSON.stringify({ ...environment, environmentId }, null, 2) + '\n');
  writeFileSync(path.join(out, 'config.json'), JSON.stringify({ ...settings, modes }, null, 2) + '\n');
  const normal = await browser.newContext();
  try {
    support = await probe(normal, page => page.evaluate(() => ({
      hasWebGPU: Boolean(navigator.gpu), webgl2: window.h22WebGL(),
    })));
    lifecycle = await probe(normal, page => page.evaluate(() => window.runH22Lifecycle())).catch(error => ({
      outcome: 'failed', reason: String(error),
    }));
  } finally { await normal.close(); }
  const fallback = await browser.newContext();
  try {
    await fallback.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    support.withoutWebGPU = await probe(fallback, page => page.evaluate(async () => ({
      unavailable: await window.runH22({}), webgl2: window.h22WebGL(),
    })));
    assert.equal(support.withoutWebGPU.unavailable.outcome, 'unsupported');
  } finally { await fallback.close(); }
  writeFileSync(path.join(out, 'correctness.json'), JSON.stringify({ support, lifecycle }, null, 2) + '\n');

  for (let block = 1; block <= settings.blocks; block++) {
    for (const size of settings.sizes) {
      for (const scenario of settings.scenarios) {
        const shift = (block - 1) % modes.length;
        const order = [...modes.slice(shift), ...modes.slice(0, shift)];
        for (const [index, variant] of order.entries()) {
          const result = await trial(size, scenario, block, variant, index + 1);
          allTrials.push(result);
          appendFileSync(trace, JSON.stringify(result) + '\n');
        }
      }
    }
    writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summarize(), null, 2) + '\n');
  }
  const failures = allTrials.filter(row => row.outcome === 'failed');
  for (const failed of failures) console.error(failed.size, failed.scenario, failed.variant, failed.reason ?? failed.correctness.errors);
  console.log(out, {
    completed: allTrials.filter(row => row.outcome === 'completed').length,
    failed: failures.length, unsupported: allTrials.filter(row => row.outcome === 'unsupported').length, lifecycle: lifecycle.outcome,
  });
  if (failures.length || lifecycle.outcome === 'failed') process.exitCode = 1;
  else if (!allTrials.some(row => row.outcome === 'completed')) process.exitCode = 2;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
