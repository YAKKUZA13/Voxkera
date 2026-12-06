import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, createWriteStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, totalmem, version } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createGzip } from 'node:zlib';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { root, walk } from '../../scripts/lib.mjs';
import { installGpuCounters } from '../../scripts/instance-gl-counters.mjs';
import { owlSource } from './grouping.mjs';
import { caps, counterCalibration, gate, mainCases, oracleCases, profileCases, variants as allVariants } from './protocol.mjs';
import { caseTrajectory } from './trajectory.mjs';

const options = parseArgs({ options: {
  mode: { type: 'string' }, blocks: { type: 'string' }, frames: { type: 'string' }, cases: { type: 'string' },
  variants: { type: 'string' }, channel: { type: 'string' }, angle: { type: 'string' }, output: { type: 'string' },
  'gl-counters': { type: 'string' }, 'recover-prefix': { type: 'string' }, 'archived-launcher': { type: 'string' },
} }).values;
const mode = options.mode ?? 'smoke';
assert.ok(['smoke', 'oracle', 'calibration', 'primary', 'counts', 'profile'].includes(mode));
const defaultCases = {
  smoke: ['scale-100', 'mixed-25'], calibration: Object.keys(counterCalibration.strata), profile: profileCases,
}[mode];
const cases = (mode === 'oracle' ? oracleCases : mainCases).filter(spec =>
  !(options.cases || defaultCases) || (options.cases?.split(',') ?? defaultCases).includes(spec.id));
assert.ok(cases.length, 'No selected H29 case');
const variants = options.variants?.split(',') ?? allVariants;
assert.ok(variants.every(value => allVariants.includes(value)));
const blockDefaults = { primary: 7, calibration: counterCalibration.blocks };
const frameDefaults = { primary: 48, calibration: counterCalibration.frames, profile: 48, counts: 48 };
const blocks = Number(options.blocks ?? blockDefaults[mode] ?? 1);
const frames = Number(options.frames ?? frameDefaults[mode] ?? 6);
assert.ok(Number.isSafeInteger(blocks) && blocks >= 1 && Number.isSafeInteger(frames) && frames >= 4);
const instrumentation = mode === 'calibration' ? 'paired' : options['gl-counters'] ?? (mode === 'primary' ? 'off' : 'on');
assert.ok(instrumentation === 'on' || instrumentation === 'off' || mode === 'calibration');
assert.ok(!['oracle', 'counts', 'profile'].includes(mode) || instrumentation === 'on');
assert.ok(mode !== 'calibration' || !options['gl-counters'], 'Calibration alternates both modes');
const viewport = mode === 'oracle' ? { width: 320, height: 200 } : { width: 1280, height: 800 };
const channel = options.channel ?? (process.platform === 'win32' ? 'msedge' : undefined);
const angle = options.angle ?? (process.platform === 'win32' ? 'd3d11' : undefined);
assert.ok([undefined, 'd3d11', 'gl', 'swiftshader'].includes(angle));
const args = angle ? ['--use-angle=' + angle] : [];
if (angle === 'swiftshader') args.push('--enable-unsafe-swiftshader');
const directory = resolve(root, options.output ?? 'artifacts/research/h29');
mkdirSync(directory, { recursive: true });
const recoveryDirectory = options['recover-prefix'] ? resolve(root, options['recover-prefix']) : null;
assert.ok(!recoveryDirectory || (mode === 'primary' && instrumentation === 'off' && options['archived-launcher']));
const out = mkdtempSync(join(directory, 'browser-' + mode + (recoveryDirectory ? '-recovered-' : '-')));
const rawPath = join(out, 'trials.ndjson');
const write = (file, value) => writeFileSync(join(out, file + '.json'), JSON.stringify(value, null, 2) + '\n');
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const sourceHash = digest(readFileSync(join(root, owlSource.source)));
assert.equal(sourceHash, owlSource.sha256, 'H27 source identity changed');
const rows = [];
const study = fileURLToPath(new URL('.', import.meta.url));

const quantile = (items, p) => {
  const values = items.filter(Number.isFinite).toSorted((a, b) => a - b);
  return values[Math.ceil(values.length * p) - 1] ?? null;
};
const stats = values => ({ n: values.filter(Number.isFinite).length,
  p50: quantile(values, .5), p95: quantile(values, .95), p99: quantile(values, .99), max: quantile(values, 1) });

const calibration = Object.fromEntries(cases.map(spec => [spec.id, caseTrajectory(spec, { frames, viewport, sourceHash })]));

const rotate = (values, block) => values.map((_, index) => values[(index + block - 1) % values.length]);
const scheduled = Array.from({ length: blocks }, (_, offset) => offset + 1).flatMap(block =>
  rotate(cases, block).flatMap(spec => rotate(variants, block).map(variant => ({ block, scenario: spec.id, variant }))));
const key = ({ block, scenario, variant }) => ({ block, scenario, variant });

function recoverPrefix(path) {
  if (!path) return null;
  const config = JSON.parse(readFileSync(join(path, 'config.json')));
  const input = join(path, 'trials.ndjson');
  const prefixFile = readFileSync(input);
  assert.ok(prefixFile.at(-1) === 10, 'Interrupted evidence ends inside a row');
  const lines = prefixFile.toString('utf8').trimEnd().split('\n');
  const prior = lines.map(JSON.parse);
  assert.ok(prior.length > 0 && prior.length < scheduled.length, 'Expected a strict schedule prefix');
  assert.deepEqual(prior.map(key), scheduled.slice(0, prior.length));
  assert.deepEqual([config.mode, config.instrumentation, config.revision, config.blocks, config.frames], [mode, instrumentation, revision, blocks, frames]);
  assert.deepEqual(config.cases, cases);
  assert.deepEqual(config.variants, variants);
  assert.deepEqual(config.calibration, calibration);
  const launcher = fileURLToPath(import.meta.url);
  const archivedLauncher = resolve(root, options['archived-launcher']);
  for (const [file, hash] of Object.entries(config.buildInputs)) {
    assert.equal(digest(readFileSync(file.toLowerCase() === launcher.toLowerCase() ? archivedLauncher : file)), hash, 'Changed input: ' + file);
  }
  assert.ok(prior.every(row => ['completed', 'unsupported'].includes(row.outcome) &&
    row.caseDigest === calibration[row.scenario].caseDigest && row.environmentId === config.environmentId), 'Interrupted prefix provenance/health');
  const firstMissing = scheduled[prior.length];
  const restartIndex = scheduled.findIndex(item => item.block === firstMissing.block && item.scenario === firstMissing.scenario);
  return { config, archivedLauncher, prior, retainedLines: lines.slice(0, restartIndex), restartIndex, firstMissing,
    rawSha256: digest(prefixFile), endedAtUtc: statSync(input).mtime.toISOString() };
}
const recovery = recoverPrefix(recoveryDirectory);

function pickEqual(expected, actual) {
  assert.equal(actual?.id ?? null, expected?.id ?? null, 'Picked actor ID differs');
  if (actual && expected) assert.ok(Math.abs(actual.z - expected.z) <= gate.pickDepthTolerance, 'Picked depth differs');
}

function checkRaster(reference, value) {
  assert.equal(value.width, reference.width);
  assert.equal(value.height, reference.height);
  const base = Buffer.from(reference.rgba, 'base64'), next = Buffer.from(value.rgba, 'base64');
  let fg = 0, differences = 0, maximum = 0;
  const background = [...base.subarray(0, 3)];
  for (let i = 0; i < base.length; i += 4) {
    if ([0, 1, 2].every(n => base[i + n] === background[n] && next[i + n] === background[n])) continue;
    fg++;
    const difference = Math.max(...[0, 1, 2].map(n => Math.abs(base[i + n] - next[i + n])));
    maximum = Math.max(maximum, difference);
    if (difference > gate.rasterRgbChannelTolerance) differences++;
  }
  assert.ok(fg > 0, 'Empty oracle raster');
  return { foregroundPixels: fg, mismatchedPixels: differences, fraction: differences / fg, maximum };
}

function installProgramCounter() {
  let count = 0;
  const prototype = WebGL2RenderingContext.prototype;
  const original = prototype.linkProgram;
  prototype.linkProgram = function (program) {
    if (this.canvas.id === 'canvas') count++;
    return original.call(this, program);
  };
  window.__h29ProgramCount = () => count;
}

async function browserRun(browser, url, spec, variant, instrumentation) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  try {
    page.setDefaultTimeout(40_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (instrumentation === 'on') {
      await page.addInitScript(installGpuCounters);
      await page.addInitScript(installProgramCounter);
    }
    await page.exposeBinding('__h29Driver', ({ page }) => page.keyboard.press('KeyD'));
    await page.goto(url);
    await page.waitForFunction(() => window.__h29);
    const cancel = new AbortController();
    try {
      const result = await Promise.race([
        page.evaluate(({ spec, variant, calibration, options }) => window.__h29.run(spec, variant, calibration, options),
          { spec, variant, calibration: calibration[spec.id], options: { frames, warmFrames: 8,
            oracle: mode === 'oracle', diagnosticGpu: mode === 'profile' } }),
        delay(90_000, null, { signal: cancel.signal }).then(() => { throw new Error('H29 trial deadline'); }),
      ]);
      assert.deepEqual(errors, []);
      return { result, capabilities: await page.evaluate(() => window.__h29.capabilities()) };
    } finally { cancel.abort(); }
  } finally { await page.close(); }
}

function cleanup(result, instrumentation) {
  for (const key of ['meshes', 'geometries', 'materials', 'multiMaterials', 'nodes']) assert.equal(result.cleanup[key], result.initial[key], 'Resource lifetime: ' + key);
  if (instrumentation === 'on') {
    assert.ok(Number.isFinite(result.initial.glBytes) && Number.isFinite(result.cleanup.glBytes), 'Logical WebGL counter unavailable');
    assert.equal(result.cleanup.glBytes, result.initial.glBytes, 'Logical WebGL buffer residue after scene disposal');
  } else {
    assert.equal(result.cleanup.glBytes, null);
    assert.equal(result.initial.glBytes, null);
  }
}

function checkReplacements(result) {
  const { lifecycle, initial } = result;
  let previousRaster = lifecycle.restoredRaster;
  assert.deepEqual(lifecycle.replacements.map(entry => entry.generation), [1, 2]);
  for (const { released, uniformBuffers, hit, raster } of lifecycle.replacements) {
    pickEqual(lifecycle.initialHit, hit);
    let sceneBytes = 0;
    for (const owner of ['scene', 'light']) {
      const buffer = uniformBuffers[owner];
      assert.ok(buffer.sameBuffer && buffer.bytes > 0, 'Live scene UBO owner changed');
      sceneBytes += buffer.bytes;
    }
    assert.deepEqual(released, { ...initial, glBytes: initial.glBytes + sceneBytes }, 'Old material/geometry generation retained');
    assert.ok(checkRaster(previousRaster, raster).fraction > gate.rasterMismatchFraction, 'Template replacement did not update rendered material');
    previousRaster = raster;
  }
}

function summarize() {
  const summary = [];
  for (const spec of cases) for (const variant of variants) {
    const attempts = rows.filter(row => row.scenario === spec.id && row.variant === variant);
    const valid = attempts.filter(row => row.correctness?.passed && row.outcome === 'completed');
    const comparator = spec.geometryCount === 1 && variants.includes('stock') ? 'stock' : 'instance';
    const base = rows.filter(row => row.scenario === spec.id && row.variant === comparator &&
      row.correctness?.passed && row.outcome === 'completed');
    const paired = name => {
      const ratios = valid.flatMap(row => {
        const control = base.find(item => item.block === row.block);
        const lhs = control?.metrics[name].p95, rhs = row.metrics[name].p95;
        return lhs > 0 && rhs > 0 ? [lhs / rhs] : [];
      });
      return { ...stats(ratios), wonBlocks: ratios.filter(value => value > 1).length };
    };
    summary.push({ scenario: spec.id, variant, comparator, attempts: attempts.length, valid: valid.length,
      outcomes: attempts.map(({ block, outcome, reason }) => ({ block, outcome, reason })),
      drawPhaseP95: stats(valid.map(row => row.metrics.drawPhaseMs.p95)), frameP95: stats(valid.map(row => row.metrics.frameIntervalMs.p95)),
      cpuDrawPairedRatio: paired('drawPhaseMs'), frameP95PairedRatio: paired('frameIntervalMs'),
      frameWorkP95PairedRatio: paired('frameWorkMs'),
      inputToFrameP95: stats(valid.map(row => row.metrics.inputToFrameMs.p95)),
      drawCalls: stats(valid.map(row => row.metrics.drawCalls.p50)), submittedIndices: stats(valid.map(row => row.metrics.submittedIndices.p50)),
      updateP95: stats(valid.map(row => row.metrics.updateMs.p95)), gpuP95: stats(valid.map(row => row.metrics.gpuMs.p95)),
      residentBytes: stats(valid.map(row => row.metrics.residentBytes.max)) });
  }
  return summary;
}

function summarizeCounterCalibration() {
  return cases.flatMap(spec => (counterCalibration.strata[spec.id] ?? []).filter(variant => variants.includes(variant)).map(variant => {
    const trials = rows.filter(row => row.scenario === spec.id && row.variant === variant && row.outcome === 'completed');
    const paired = Object.fromEntries(['drawPhaseMs', 'cpuRenderMs', 'frameIntervalMs', 'updateMs'].map(name => {
      const pairs = trials.filter(row => row.instrumentation === 'on').flatMap(on => {
        const off = trials.find(row => row.block === on.block && row.instrumentation === 'off');
        if (!off) return [];
        const first = on.metrics[name].p95, second = off.metrics[name].p95;
        return [{ block: on.block, on: first, off: second, differenceMs: first - second,
          relativeDifference: second > 0 ? (first - second) / second : null }];
      });
      return [name, { pairs, relativeDifference: stats(pairs.map(pair => pair.relativeDifference)),
        differenceMs: stats(pairs.map(pair => pair.differenceMs)) }];
    }));
    const insensitive = ['drawPhaseMs', 'frameIntervalMs'].every(name => {
      const values = paired[name].pairs;
      return values.length === counterCalibration.blocks && values.every(pair =>
        pair.off >= counterCalibration.clockResolutionMs && Number.isFinite(pair.relativeDifference) &&
        Math.abs(pair.relativeDifference) <= counterCalibration.maximumRelativeP95Difference);
    });
    return { scenario: spec.id, variant, paired, insensitive,
      drawCallsWithHooks: stats(trials.filter(row => row.instrumentation === 'on').map(row => row.metrics.drawCalls.p50)) };
  }));
}

let browser, server;
try {
  const bundle = join(recoveryDirectory ?? out, 'build');
  const vite = { root: study, configFile: false, logLevel: 'error',
    build: { outDir: bundle, emptyOutDir: false, rollupOptions: { input: join(study, 'index.html') } } };
  if (!recovery) await build(vite);
  const bundleHashes = Object.fromEntries(walk(bundle).map(file => [relative(bundle, file), digest(readFileSync(file))]));
  if (recovery) assert.deepEqual(bundleHashes, recovery.config.bundle, 'Archived Vite bundle changed');
  server = await preview({ ...vite, preview: { host: '127.0.0.1', port: 0, open: false, strictPort: true } });
  browser = await chromium.launch({ channel, headless: true, args });
  const session = await browser.newBrowserCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  await session.detach();
  const gpuRenderer = gpu.auxAttributes?.glRenderer ?? null;
  let powerPlan = null;
  if (process.platform === 'win32') {
    try { powerPlan = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).match(/([0-9a-f-]{36})(.*)$/im)?.[0] ?? null; }
    catch { /* Optional metadata. */ }
  }
  const environment = { browser: browser.version(), gpuRenderer, devices: gpu.devices, softwareRenderer: gpuRenderer === null ? null :
    /swiftshader|llvmpipe|basic render/i.test(gpuRenderer), angle: angle ?? null, args, headless: true, node: process.version,
    channel: channel ?? 'playwright', viewport, dpr: 1, powerPlan, cpu: cpus()[0]?.model, threads: availableParallelism(),
    systemMemoryBytes: totalmem(), os: version() };
  const environmentId = digest(JSON.stringify(environment));
  write('environment', { environmentId, ...environment });
  const packageInputs = ['voxel-babylon', 'voxel-core', 'engine-recipe'].map(name => {
    const entry = realpathSync(join(root, 'node_modules', '@voxkera', name, 'dist/index.js'));
    return [name, { path: entry, sha256: digest(readFileSync(entry)) }];
  });
  const dependencyInputs = ['@babylonjs/core', 'vite', 'playwright', 'zod', ...packageInputs.map(([name]) => '@voxkera/' + name)].map(name => {
    const path = realpathSync(join(root, 'node_modules', name, 'package.json'));
    const bytes = readFileSync(path);
    return [name, { path, sha256: digest(bytes), version: JSON.parse(bytes).version }];
  });
  const libraryCheckout = resolve(packageInputs[0][1].path, '../../../..');
  const studyInputs = readdirSync(study, { withFileTypes: true }).filter(entry => entry.isFile() && /\.(mjs|html|json|md|py)$/.test(entry.name));
  const sourceInputs = [...studyInputs.map(entry => join(study, entry.name)),
    join(root, owlSource.source), join(root, 'scripts/instance-gl-counters.mjs'), join(root, 'examples/benchmark-support/gpu-timer.ts')];
  const config = { revision, environmentId, dirty: git('status', '--short', '--untracked-files=normal'), mode, blocks, frames,
    cases, variants, instrumentation, gate, caps, calibration, counterCalibration, owlSource,
    lockfile: digest(readFileSync(join(root, 'package-lock.json'))),
    buildInputs: Object.fromEntries(sourceInputs.map(file => [file, digest(readFileSync(file))])),
    resolver: Object.fromEntries(packageInputs), dependencies: Object.fromEntries(dependencyInputs),
    libraryCheckout: { path: libraryCheckout, revision: git('-C', libraryCheckout, 'rev-parse', 'HEAD') },
    bundle: bundleHashes };
  if (recovery) {
    for (const name of ['environmentId', 'lockfile', 'resolver', 'dependencies', 'libraryCheckout', 'caps', 'gate']) {
      assert.deepEqual(config[name], recovery.config[name], 'Recovery provenance diverged at ' + name);
    }
    const startedAtUtc = new Date().toISOString();
    write('recovery', { directory: recoveryDirectory, bundle, archivedLauncher: recovery.archivedLauncher,
      archivedLauncherSha256: digest(readFileSync(recovery.archivedLauncher)), launcherSha256: digest(readFileSync(fileURLToPath(import.meta.url))),
      endedAtUtc: recovery.endedAtUtc, startedAtUtc, gapMs: Date.parse(startedAtUtc) - Date.parse(recovery.endedAtUtc),
      rawSha256: recovery.rawSha256, retained: recovery.restartIndex, priorRows: recovery.prior.length,
      omitted: recovery.prior.slice(recovery.restartIndex).map(key), firstMissing: recovery.firstMissing,
      resumedSchedule: scheduled.slice(recovery.restartIndex), browserProcess: 'fresh' });
    writeFileSync(rawPath, recovery.retainedLines.join('\n') + '\n');
    rows.push(...recovery.prior.slice(0, recovery.restartIndex).map(({ details, ...row }) => row));
  }
  write('config', config);
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/';
  for (let block = 1; block <= blocks; block++) {
    const order = rotate(cases, block);
    for (const spec of order) {
      if (recovery && !scheduled.slice(recovery.restartIndex).some(item => item.block === block && item.scenario === spec.id)) continue;
      const rotated = rotate(variants, block);
      const referenceVariant = spec.geometryCount === 1 && variants.includes('stock') ? 'stock' : 'mesh';
      const orderOfVariants = mode === 'oracle' ? [referenceVariant, ...rotated.filter(value => value !== referenceVariant)] :
        mode === 'calibration' ? rotated.filter(value => counterCalibration.strata[spec.id]?.includes(value)) : rotated;
      const instruments = mode === 'calibration' ? (block % 2 ? ['on', 'off'] : ['off', 'on']) : [instrumentation];
      let reference;
      for (const variant of orderOfVariants) for (const instrument of instruments) {
        const trialStartedAt = performance.now();
        const identity = { study: 'H29', revision, environmentId, scenario: spec.id, seed: spec.seed,
          caseDigest: calibration[spec.id].caseDigest, block, trial: 1,
          variant, instrumentation: instrument, ...(recovery ? { processSegment: 'resumed' } : {}), phase: { oracle: 'correctness', calibration: 'counter-calibration',
            profile: 'diagnostic-gpu', counts: 'diagnostic-counters' }[mode] ?? 'warm' };
        let row, details;
        try {
          const { result, capabilities } = await browserRun(browser, url, spec, variant, instrument);
          details = { ...result, capabilities };
          if (result.outcome === 'unsupported') {
            row = { ...identity, outcome: 'unsupported', reason: result.reason, metrics: {}, correctness: null };
          } else {
            cleanup(result, instrument);
            const correctness = { passed: true };
            if (mode === 'oracle') {
              for (const capture of result.oracle) for (const probe of capture.probes) pickEqual(probe.expected, probe.actual);
              if (result.lifecycle) {
                pickEqual(result.lifecycle.expectedAbsent, result.lifecycle.absent);
                pickEqual(result.lifecycle.initialHit, result.lifecycle.restored);
                assert.equal(result.lifecycle.removedId, 1);
                checkReplacements(result);
              }
              const rasters = [...result.oracle.map(capture => capture.raster), ...(result.lifecycle?.replacements.map(entry => entry.raster) ?? [])];
              if (variant === referenceVariant) reference = rasters;
              assert.ok(reference, 'Missing raster reference');
              correctness.raster = rasters.map((raster, n) => checkRaster(reference[n], raster));
              assert.ok(correctness.raster.every(value => value.fraction <= gate.rasterMismatchFraction), 'Raster parity gate');
            }
            const metrics = {
              drawPhaseMs: stats(result.raw.map(frame => frame.drawPhaseMs)), cpuRenderMs: stats(result.raw.map(frame => frame.cpuRenderMs)),
              frameWorkMs: stats(result.raw.map(frame => frame.updateMs + frame.cpuRenderMs)),
              frameIntervalMs: stats(result.raw.map(frame => frame.intervalMs)), updateMs: stats(result.raw.map(frame => frame.updateMs)),
              frameBudgetMisses: result.raw.filter(frame => frame.intervalMs > gate.frameBudgetMs).length,
              drawCalls: stats(result.raw.map(frame => frame.drawCalls)), submittedIndices: stats(result.raw.map(frame => frame.submittedIndices)),
              uploadBytes: stats(result.raw.map(frame => frame.uploadBytes)), residentBytes: stats(result.raw.map(frame => frame.residentBytes)),
              gpuMs: stats(result.gpu.samples.map(item => item.gpuMs)),
              inputToFrameMs: stats(result.input.filter(event => Number.isFinite(event.frameAt)).map(event => event.frameAt - event.eventAt)),
              inputToHandlerMs: stats(result.input.map(event => event.handledAt - event.eventAt)),
              inputDelivery: { issued: result.issued.length, trusted: result.input.length,
                framed: result.input.filter(event => Number.isFinite(event.frameAt)).length },
              pickingMs: stats(result.input.map(event => event.finishedAt - event.handledAt)),
              memory: result.memory, prepareMs: result.prepareMs, layoutBuildMs: result.layoutBuildMs,
              firstRenderableFrameMs: result.cold.firstRenderableFrameMs, firstDrawObservedMs: result.cold.firstDrawObservedMs,
              rebuildMs: result.lifecycle?.rebuildMs ?? result.rebuildMs ?? null, linkedPrograms: result.linkedPrograms,
            };
            row = { ...identity, outcome: 'completed', metrics, correctness };
          }
        } catch (error) {
          row = { ...identity, outcome: error.message === 'H29 trial deadline' ? 'timeout' : 'failed', reason: error.message,
            error: error.stack, metrics: {}, correctness: { passed: false } };
          process.exitCode = 1;
          console.error(spec.id, variant, error.message);
        }
        row.trialWallMs = performance.now() - trialStartedAt;
        appendFileSync(rawPath, JSON.stringify({ ...row, ...(details ? { details } : {}) }) + '\n');
        rows.push(row);
      }
    }
  }
} catch (error) {
  write('failure', { error: error.stack });
  console.error(error);
  process.exitCode = 1;
} finally {
  if (rows.length) {
    const summary = mode === 'calibration' ? summarizeCounterCalibration() : summarize();
    write('summary', { mode, revision, instrumentation, valid: rows.filter(row => row.outcome === 'completed').length,
      offered: rows.length, cases: summary, ...(mode === 'calibration' ? { counterNoiseGate: summary.length === 3 &&
        summary.every(value => value.insensitive), policy: counterCalibration } : {}),
      limitations: { hardwarePresent: 'Scene frame completion only', physicalVram: 'GL logical bytes only',
        gpuMs: mode === 'profile' ? 'Async GPU timestamp extension where supported' : 'Collected only in separate profile mode' } });
    await pipeline(createReadStream(rawPath), createGzip(), createWriteStream(rawPath + '.gz'));
  }
  await browser?.close();
  await server?.close();
  console.log(out);
}

