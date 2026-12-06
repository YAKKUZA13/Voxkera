import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, version } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { root, walk } from '../../scripts/lib.mjs';
import { buildAndServe, variants } from './browser-build.mjs';
import { profileMemory, profileScenarios, runChurn } from './browser-memory.mjs';

const options = parseArgs({ options: {
  mode: { type: 'string' }, output: { type: 'string' }, blocks: { type: 'string' },
  channel: { type: 'string' }, angle: { type: 'string' }, 'duration-ms': { type: 'string' },
  variant: { type: 'string' },
} }).values;
const mode = options.mode ?? 'smoke';
assert.ok(['smoke', 'primary', 'profile', 'churn'].includes(mode), 'Invalid --mode');
const blocks = Number(options.blocks ?? (mode === 'primary' ? 7 : 1));
const warmObservations = mode === 'smoke' ? 2 : 44;
const durationMs = Number(options['duration-ms'] ?? 600_000);
const selected = options.variant ? [options.variant] : variants;
assert.ok(selected.every(variant => variants.includes(variant)), 'Invalid variant');
assert.ok(mode === 'churn' || selected.length === variants.length, '--variant is for split churn runs only');
assert.ok(Number.isSafeInteger(blocks) && blocks > 0, 'Invalid block count');
assert.ok(Number.isSafeInteger(durationMs) && durationMs > 0, 'Invalid duration');
const channel = options.channel ?? (process.platform === 'win32' ? 'msedge' : undefined);
const angle = options.angle ?? (process.platform === 'win32' ? 'd3d11' : undefined);
assert.ok([undefined, 'd3d11', 'gl', 'swiftshader'].includes(angle), 'Invalid ANGLE backend');
const args = angle ? ['--use-angle=' + angle] : [];
if (angle === 'swiftshader') args.push('--enable-unsafe-swiftshader');
const scenarios = ['recipe-knight', 'recipe-owl', 'recipe-combined', 'sparse-2', 'sparse-4', 'control-dense'];
const viewport = { width: 1280, height: 800 };
const gates = { minPairs: 7, minWins: 6, endToEndRatio: 1.15, allocationOrRetentionReduction: .20,
  maxP95Regression: .05, absoluteP95AppliesBelowMs: 1, maxSubMsP95IncreaseMs: .1,
  maxUnapprovedH27Regression: .05 };
const outputRoot = resolve(root, options.output ?? 'research/h21/results');
mkdirSync(outputRoot, { recursive: true });
const out = mkdtempSync(join(outputRoot, 'browser-' + mode + '-'));
const raw = join(out, 'trials.ndjson');
const write = (file, value) => writeFileSync(join(out, file + '.json'), JSON.stringify(value, null, 2) + '\n');
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const pages = new Map(), rows = [];
const record = value => {
  appendFileSync(raw, JSON.stringify(value) + '\n');
  rows.push(value);
};

async function openPage(browser, url, work) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  try {
    page.setDefaultTimeout(30_000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.waitForFunction(() => window.__h21);
    const result = await work(page);
    assert.deepEqual(errors, [], 'Browser page errors');
    return result;
  } finally {
    await page.close();
  }
}

function verify(snapshot, name) {
  assert.match(snapshot.hash, /^[0-9a-f]{64}$/);
  assert.ok(snapshot.weight > 0, 'Empty ' + name);
  const desired = name === 'oracle-invalid-recipe' ? 'rejected' : name.includes('recipe') ? 'compiled' : 'meshed';
  assert.equal(snapshot.status, desired, name);
}

async function checkVariant(browser, variant) {
  return openPage(browser, pages.get(variant).url, async page => {
    const names = await page.evaluate(() => window.__h21.names());
    const result = {};
    for (const name of names) {
      const snapshot = await page.evaluate(name => window.__h21.oracle(name), name);
      verify(snapshot, name);
      result[name] = snapshot;
    }
    return result;
  });
}

async function timingTrial(browser, variant, scenario, expected) {
  return openPage(browser, pages.get(variant).url, async page => {
    const measure = repeats => page.evaluate(({ name, repeats }) => window.__h21.measure(name, repeats), { name: scenario, repeats });
    const check = ({ elapsed, checksum }, repeats) => {
      assert.equal(elapsed.length, repeats);
      assert.ok(elapsed.every(value => Number.isFinite(value) && value >= 0));
      assert.equal(checksum, expected.weight * repeats);
      return elapsed;
    };
    const cold = check(await measure(1), 1);
    check(await measure(8), 8);
    const warm = [];
    for (let count = 0; count < warmObservations; count += 4) {
      const step = Math.min(4, warmObservations - count);
      warm.push(...check(await measure(step), step));
    }
    return { cold, warm };
  });
}
const quantile = (samples, p) => {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1] ?? null;
};
function summarize() {
  return scenarios.map(scenario => {
    const trials = rows.filter(row => row.scenario === scenario && row.outcome === 'completed');
    return { scenario, phase: ['cold', 'warm'].map(phase => {
      const byVariant = Object.fromEntries(variants.map(variant =>
        [variant, trials.filter(row => row.variant === variant && row.phase === phase)]));
      const candidate = byVariant[variants[1]];
      const ratios = byVariant[variants[0]].flatMap(row => {
        const paired = candidate.find(entry => entry.block === row.block);
        const denominator = paired && quantile(paired.metrics.durationMs, .5);
        return denominator ? [quantile(row.metrics.durationMs, .5) / denominator] : [];
      });
      const metrics = Object.fromEntries(variants.map(variant => {
        const samples = byVariant[variant].flatMap(row => row.metrics.durationMs);
        return [variant, { blocks: byVariant[variant].length, samples: samples.length,
          p50Ms: quantile(samples, .5), p95Ms: samples.length >= 300 ? quantile(samples, .95) : null,
          p99Ms: null }];
      }));
      const baselineTail = metrics[variants[0]].p95Ms, candidateTail = metrics[variants[1]].p95Ms;
      const maxTailChange = baselineTail < gates.absoluteP95AppliesBelowMs ? gates.maxSubMsP95IncreaseMs
        : baselineTail * gates.maxP95Regression;
      const medianPairedRatio = quantile(ratios, .5), wonBlocks = ratios.filter(ratio => ratio > 1).length;
      const timingGate = ratios.length < gates.minPairs || baselineTail === null || candidateTail === null ? null :
        wonBlocks >= gates.minWins && medianPairedRatio >= gates.endToEndRatio && candidateTail - baselineTail <= maxTailChange;
      return { phase, metrics, medianPairedRatio, timingGate, wonBlocks, pairs: ratios.length,
        ratioRange: ratios.length ? [Math.min(...ratios), Math.max(...ratios)] : null };
    }) };
  });
}

const revision = git('rev-parse', 'HEAD');
let browser;
try {
  for (const variant of selected) pages.set(variant, await buildAndServe(variant, join(out, 'build-' + variant)));
  if (selected.length > 1) {
    const baseline = pages.get(variants[0]).provenance, candidate = pages.get(variants[1]).provenance;
    assert.deepEqual(Object.keys(baseline).sort(), Object.keys(candidate).sort());
    for (const [file, version] of Object.entries(baseline)) {
      assert.equal(version.changed, false, file);
      assert.equal(candidate[file].changed, true, file);
      assert.equal(candidate[file].before, version.before, file);
    }
  }
  browser = await chromium.launch({ channel, headless: true, args });
  const session = await browser.newBrowserCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  await session.detach();
  const gpuRenderer = gpu.auxAttributes?.glRenderer ?? null;
  const softwareRenderer = gpuRenderer === null ? null : /swiftshader|llvmpipe|basic render/i.test(gpuRenderer);
  let powerPlan = null;
  if (process.platform === 'win32') {
    try { powerPlan = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).match(/([0-9a-f-]{36})(.*)$/im)?.[0] ?? null; }
    catch { /* Optional metadata. */ }
  }
  const browserMode = await openPage(browser, pages.get(selected[0]).url, page =>
    page.evaluate(() => ({ crossOriginIsolated, secureContext: isSecureContext, visibility: document.visibilityState })));
  const environment = { browser: browser.version(), channel: channel ?? 'playwright', angle: angle ?? null,
    args, headless: true, gpu: gpu.devices, gpuRenderer, softwareRenderer, node: process.version, os: version(),
    cpu: cpus()[0]?.model, logicalThreads: availableParallelism(), powerPlan, viewport, dpr: 1,
    ...browserMode, note: 'Browser CPU workload with no GL draw or Worker' };
  const environmentId = digest(JSON.stringify(environment));
  write('environment', { environmentId, ...environment });
  write('config', { study: 'H21', revision, dirty: git('status', '--short', '--untracked-files=normal'),
    lockfile: digest(readFileSync(join(root, 'package-lock.json'))), mode, blocks, durationMs, scenarios, warmObservations,
    builds: Object.fromEntries([...pages].map(([variant, { outDir }]) =>
      [variant, Object.fromEntries(walk(outDir).map(file => [relative(outDir, file), digest(readFileSync(file))]))])),
    transforms: Object.fromEntries([...pages].map(([variant, { provenance }]) => [variant, provenance])),
    sources: Object.fromEntries(['browser.html', 'browser.mjs', 'browser-page.mjs', 'browser-build.mjs', 'browser-memory.mjs',
      '../../examples/character/public/characters/black-gold-knight.json', '../../examples/asset-game/public/assets/studio-owl.json',
      '../../examples/terrain/src/world.ts', '../../packages/engine-recipe/src/character-schema.ts',
      '../../packages/voxel-core/src/voxel-greedy.ts', '../../scripts/runtime-model-profiles.mjs'].map(file =>
      [file, digest(readFileSync(new URL(file, import.meta.url)))])),
    gates,
    phase: { cold: 'First workload in fresh context after page initialization', warm: 'Eight untimed whole-operation warmups, batches of four' } });

  const snapshots = {};
  for (const variant of selected) snapshots[variant] = await checkVariant(browser, variant);
  if (selected.length > 1) assert.deepEqual(snapshots[variants[0]], snapshots[variants[1]], 'Candidate snapshot mismatch');
  write('correctness', { passed: true, comparedVariants: selected.length, snapshots });

  if (mode === 'profile' || mode === 'churn') {
    for (const variant of selected) {
      const url = pages.get(variant).url;
      try {
        let result;
        if (mode === 'profile') {
          const profiles = [];
          for (const scenario of profileScenarios) {
            profiles.push(await openPage(browser, url, page => profileMemory(page, out, variant, scenario)));
          }
          result = { allocationSamplingIntervalBytes: 8192, profiles,
            note: 'Sampled allocation estimate and JS heap peak. Forced-GC live/disposed deltas in separate cold and warm phases.' };
        } else result = await openPage(browser, url, page => runChurn(page, out, variant, durationMs));
        write(variant + '-' + mode, { variant, outcome: 'completed', ...result });
      } catch (error) {
        write(variant + '-' + mode, { variant, outcome: 'failed', error: error.stack });
        process.exitCode = 1;
        break;
      }
    }
  } else {
    trials: for (let block = 1; block <= blocks; block++) {
      const order = scenarios.map((_, i) => scenarios[(i + block - 1) % scenarios.length]);
      for (const scenario of order) for (const variant of block % 2 ? selected : selected.toReversed()) {
        const identity = { study: 'H21', revision, environmentId, scenario, variant, block, seed: 417, trial: 1 };
        try {
          const result = await timingTrial(browser, variant, scenario, snapshots[variant][scenario]);
          for (const [phase, durationMs] of Object.entries(result)) {
            record({ ...identity, phase, outcome: 'completed', metrics: { durationMs },
              correctness: { passed: true, reference: snapshots[variant][scenario].hash } });
          }
        } catch (error) {
          record({ ...identity, phase: null, outcome: 'failed', metrics: {}, error: error.stack, correctness: { passed: false } });
          process.exitCode = 1;
          break trials;
        }
      }
    }
    write('summary', { decision: 'inconclusive', reason: 'Wave A H27 candidate regression gate pending',
      scenarios: summarize(), unavailable: { readiness: 'Geometry/compile result is returned to browser JS; upload and actual draw excluded',
        p99: 'Insufficient independent samples', gc: 'Separate profile mode', memory: 'Separate profile/churn modes' } });
    writeFileSync(raw + '.gz', gzipSync(readFileSync(raw)));
  }
} catch (error) {
  write('failure', { error: error.stack });
  throw error;
} finally {
  await browser?.close();
  for (const { server } of pages.values()) await server.close();
  console.log(out);
}

