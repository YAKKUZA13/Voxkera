import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { walk } from '../../scripts/lib.mjs';
import { actualCompiler, irCompiler } from './ir.mjs';
import { buildArtifact, CompilerCache, compileArtifact } from './artifact.mjs';
import { inputs } from './fixtures.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({ options: {
  'wave-a': { type: 'string' }, campaign: { type: 'string', default: 'cpu' }, smoke: { type: 'boolean' },
  blocks: { type: 'string' }, samples: { type: 'string' }, channel: { type: 'string', default: 'msedge' },
  cases: { type: 'string' }, variants: { type: 'string' },
} });
const waveA = path.resolve(values['wave-a'] ?? root);
const campaign = values.campaign;
const blocks = Number(values.blocks ?? (values.smoke ? 1 : 7));
const samples = Number(values.samples ?? (values.smoke ? 1 : 4));
assert.ok(['cpu', 'browser', 'profile'].includes(campaign));
assert.ok(Number.isInteger(blocks) && blocks >= 1 && Number.isInteger(samples) && samples >= 1);
const recipes = await inputs(root, waveA);
const [owl, warden, knight] = recipes.local.map(([, text]) => text);
const repeat = (items, count) => Array.from({ length: count }, (_, index) => items[index % items.length]);
const cpu = [
  { id: 'owl-once', sources: [owl] },
  { id: 'warden-once', sources: [warden] },
  { id: 'knight-once', sources: [knight] },
  { id: 'knight-shared-16', sources: repeat([knight], 16) },
  { id: 'knight-unique-16', sources: recipes.variants },
  { id: 'repeat-deep-24', sources: [recipes.deep] },
  { id: 'unique-churn-64', sources: repeat(recipes.variantsSmall, 64).map((text, index) => {
    const recipe = JSON.parse(text);
    recipe.id = `ir-churn-${index}`;
    return JSON.stringify(recipe);
  }) },
  ...[1, 16, 64, 256].map(size =>
    ({ id: `palette-topology-${size}`, sources: repeat(recipes.variantsSmall, size) })),
];
const rendered = [
  { id: 'owl-once', sources: [owl], count: 1 },
  { id: 'knight-once', sources: [knight], count: 1 },
  { id: 'knight-shared-16', sources: [knight], count: 16 },
  { id: 'knight-unique-16', sources: recipes.variants, count: 16 },
  { id: 'repeat-deep-24', sources: [recipes.deep], count: 1 },
];
const variants = ['baseline', 'plain', 'dedup', 'axes', 'combined', 'offline', 'cache-exact', 'cache-topology'];
const activeVariants = values.variants?.split(',') ?? (values.smoke ? ['baseline', 'combined', 'offline', 'cache-topology'] : variants);
assert.ok(activeVariants.includes('baseline') && new Set(activeVariants).size === activeVariants.length &&
  activeVariants.every(name => variants.includes(name)), 'Invalid variant selection or missing baseline');
const available = campaign === 'cpu' ? cpu : rendered;
const matrix = values.cases ? values.cases.split(',').map(id => {
  const match = available.find(item => item.id === id);
  assert.ok(match, `Unknown H28 scenario ${id}`);
  return match;
}) : available.filter(caseInfo =>
  !values.smoke || ['owl-once', 'knight-once', 'palette-topology-16'].includes(caseInfo.id));
const sha = data => createHash('sha256').update(data).digest('hex');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const destination = path.join(root, 'artifacts/research/h28/measure');
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, `${campaign}-`));
console.log(out);
const records = [];
const write = (name, data) => writeFileSync(path.join(out, name), JSON.stringify(data, null, 2) + '\n');
function record(data) {
  const row = { study: 'H28', revision, campaign, ...data };
  records.push(row);
  appendFileSync(path.join(out, 'trials.ndjson'), JSON.stringify(row) + '\n');
}

const viewport = { width: 800, height: 500 };
const environment = { os: os.version(), cpu: os.cpus()[0].model.trim(), node: process.version,
  logicalCpus: os.availableParallelism(), viewport, dpr: 1, powerPlan: null };
if (process.platform === 'win32') {
  try { environment.powerPlan = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8', windowsHide: true }).trim(); } catch {}
}
write('config.json', { revision, campaign, smoke: Boolean(values.smoke), blocks, samples, variants: activeVariants, viewport,
  lockfileSha256: sha(readFileSync(path.join(root, 'package-lock.json'))),
  packageEntrypoints: Object.fromEntries(['@voxkera/engine-recipe', '@voxkera/voxel-core', '@voxkera/voxel-babylon']
    .map(name => {
      const file = fileURLToPath(import.meta.resolve(name));
      return [name, { file, sha256: sha(readFileSync(file)) }];
    })),
  references: Object.fromEntries(['research/h23/recipes.mjs', 'research/h21/results/browser-primary-mfBkeF/summary.json',
    'research/h27/results/pilot-DOEG91/config.json', 'research/e6/content-cache.mjs']
    .map(file => [file, sha(readFileSync(path.join(waveA, file)))])),
  cases: matrix.map(item => ({ id: item.id, count: item.count, sources: item.sources.map(sha) })),
  harness: Object.fromEntries(['ir.mjs', 'artifact.mjs', 'measure.mjs', 'browser-page.mjs', 'fixtures.mjs'].map(file =>
    [file, sha(readFileSync(path.join(root, 'research/h28', file)))])),
});
const order = (list, block) => Array.from({ length: list.length }, (_, i) => list[(i + block - 1) % list.length]);
const proofByCase = new Map();

async function cpuTrial(variant, { sources }, artifacts) {
  const cache = variant.startsWith('cache-')
    ? new CompilerCache({ maxEntries: 16, topology: variant === 'cache-topology' }) : null;
  let voxels = 0;
  const timers = {};
  const paths = {};
  const start = performance.now();
  try {
    for (const source of sources) {
      const row = variant === 'baseline' ? actualCompiler(source)
        : variant === 'offline' ? await compileArtifact(source, 'combined', artifacts.get(source))
        : cache ? await cache.compile(source, 'combined') : irCompiler(source, variant);
      const { result, path, ...metrics } = row;
      if (!result.ok) throw new Error(JSON.stringify(result.errors));
      voxels += result.asset.metrics.voxels;
      paths[path ?? variant] = (paths[path ?? variant] ?? 0) + 1;
      for (const [name, value] of Object.entries(metrics)) if (Number.isFinite(value)) timers[name] = (timers[name] ?? 0) + value;
    }
    const elapsedMs = performance.now() - start;
    const cacheStatus = cache?.stats() || null;
    return { elapsedMs, paths, voxels, timers, cache: cacheStatus };
  } finally { if (cache) cache.close(); }
}

async function runCpu() {
  const artifacts = new Map();
  const sourceSet = new Set(matrix.flatMap(item => item.sources));
  for (const source of activeVariants.includes('offline') ? sourceSet : []) {
    const start = performance.now();
    const artifact = await buildArtifact(source, 'combined');
    const offlineMs = performance.now() - start;
    assert.ok(artifact.bytes);
    artifacts.set(source, artifact);
    record({ outcome: 'completed', phase: 'offline-compile', variant: 'offline', sourceHash: sha(source),
      metrics: { offlineMs, bytes: artifact.bytes.length, compiler: artifact.manifest } });
  }
  const reference = new Map([...sourceSet].map(source => {
    const { result } = actualCompiler(source);
    assert.ok(result.ok);
    return [source, result.asset.metrics.voxels];
  }));
  for (let block = 1; block <= blocks; block++) {
    for (const scenario of order(matrix, block)) {
      const expected = scenario.sources.reduce((total, source) => total + reference.get(source), 0);
      for (const variant of order(activeVariants, block)) {
        const first = await cpuTrial(variant, scenario, artifacts);
        assert.equal(first.voxels, expected);
        record({ outcome: 'completed', block, scenario: scenario.id, variant, phase: 'first', metrics: first });
        for (let trial = 1; trial <= samples; trial++) {
          const metrics = await cpuTrial(variant, scenario, artifacts);
          assert.equal(metrics.voxels, first.voxels);
          record({ outcome: 'completed', block, scenario: scenario.id, variant, phase: 'steady', trial, metrics });
        }
      }
    }
  }
}

async function browserRun() {
  const scriptRoot = path.join(root, 'research/h28');
  const outDir = path.join(out, 'dist');
  await build({ root: scriptRoot, configFile: false, logLevel: 'error',
    build: { outDir, rollupOptions: { input: path.join(scriptRoot, 'browser.html') } } });
  write('build.json', Object.fromEntries(walk(outDir).map(file =>
    [path.relative(outDir, file).replaceAll(path.sep, '/'), sha(readFileSync(file))])));
  const server = await preview({ root: scriptRoot, configFile: false, logLevel: 'silent',
    build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/browser.html`;
  let browser;
  try {
    browser = await chromium.launch({ channel: values.channel, headless: true, args: ['--use-angle=d3d11'] });
    const connection = await browser.newBrowserCDPSession();
    const { gpu } = await connection.send('SystemInfo.getInfo');
    await connection.detach();
    Object.assign(environment, { browser: browser.version(), renderer: gpu.auxAttributes?.glRenderer, devices: gpu.devices });
    for (let block = 1; block <= blocks; block++) {
      for (const scenario of order(matrix, block)) {
        for (const variant of order(campaign === 'profile' ? ['baseline', 'combined'] : activeVariants, block)) {
          const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
          try {
            const page = await context.newPage();
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.exposeBinding('__h28DriveInput', ({ page }) => page.keyboard.press('KeyD'));
            await page.goto(url);
            await page.waitForFunction(() => window.__h28);
            environment.page ??= await page.evaluate(() => ({
              dpr: devicePixelRatio, isolation: crossOriginIsolated, visible: document.visibilityState,
              webgl2: Boolean(document.querySelector('canvas').getContext('webgl2')),
            }));
            await page.evaluate(({ variant, sources }) => window.__h28.prepare(variant, sources), { variant, sources: scenario.sources });
            const run = (verify, input) => page.evaluate(flags => window.__h28.run(flags),
              { sources: scenario.sources, variant, instanceCount: scenario.count, verify, input });
            const first = await run(true, true);
            const proof = sha(JSON.stringify([first.fingerprints, first.geometry, first.visibleActors]));
            if (proofByCase.has(scenario.id)) assert.equal(proof, proofByCase.get(scenario.id));
            else proofByCase.set(scenario.id, proof);
            assert.deepEqual(errors, []);
            record({ phase: 'first', outcome: 'completed', block, scenario: scenario.id, variant, proof, metrics: first });
            if (campaign === 'profile') {
              const cdp = await context.newCDPSession(page);
              await cdp.send('HeapProfiler.collectGarbage');
              const before = await cdp.send('Runtime.getHeapUsage');
              await cdp.send('HeapProfiler.startSampling', { samplingInterval: 8192,
                includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
              for (let trial = 0; trial < samples; trial++) await run(false, false);
              const { profile } = await cdp.send('HeapProfiler.stopSampling');
              const during = await cdp.send('Runtime.getHeapUsage');
              await cdp.send('HeapProfiler.collectGarbage');
              const settled = await cdp.send('Runtime.getHeapUsage');
              const retained = await page.evaluate(({ source, variant }) => window.__h28.retain(source, variant, 4),
                { source: scenario.sources[0], variant });
              await cdp.send('HeapProfiler.collectGarbage');
              const whileHeld = await cdp.send('Runtime.getHeapUsage');
              await page.evaluate(() => window.__h28.release());
              await cdp.send('HeapProfiler.collectGarbage');
              const after = await cdp.send('Runtime.getHeapUsage');
              await cdp.detach();
              const profileFile = `profile-${block}-${scenario.id}-${variant}.json`;
              write(profileFile, profile);
              record({ phase: 'allocation-profile', outcome: 'completed', block, scenario: scenario.id, variant,
                metrics: { before, during, settled, retained, whileHeld, after, samples, sampleCount: profile.samples.length,
                  sampledBytes: profile.samples.reduce((sum, item) => sum + item.size, 0), profileFile } });
            } else {
              for (let trial = 1; trial <= samples; trial++) {
                const metrics = await run(false, true);
                record({ phase: 'steady', outcome: 'completed', block, scenario: scenario.id, variant, trial, metrics });
              }
            }
            const disposal = await page.evaluate(() => window.__h28.clear());
            assert.ok(disposal.after.every(cache => cache.entries === 0 && cache.logicalBytes === 0));
            assert.deepEqual(errors, []);
            record({ phase: 'dispose', outcome: 'completed', block, scenario: scenario.id, variant, disposal });
          } finally { await context.close(); }
        }
      }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}

const stat = values => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const p = q => sorted[Math.ceil(sorted.length * q) - 1] ?? null;
  return { n: sorted.length, p50: p(.5), p95: p(.95), p99: p(.99) };
};
const duration = row => row.metrics.elapsedMs ?? row.metrics.readyMs;
function stages(rows) {
  const keys = new Set(rows.flatMap(row => {
    const metrics = row.metrics;
    return Object.keys(metrics.timers ?? metrics.stages?.[0] ?? {});
  }));
  return Object.fromEntries([...keys].map(key => [key, stat(rows.map(({ metrics }) => {
    if (metrics.timers) return metrics.timers[key];
    const recorded = (metrics.stages ?? []).map(stage => stage[key]).filter(Number.isFinite);
    return recorded.length ? recorded.reduce((total, value) => total + value, 0) : null;
  }))]));
}
function summary() {
  const scopes = Map.groupBy(records.filter(row => row.phase === 'steady' || row.phase === 'first'),
    row => `${row.scenario}/${row.phase}`);
  return Object.fromEntries([...scopes].map(([scope, group]) => [scope,
    Object.fromEntries([...Map.groupBy(group, row => row.variant)].map(([variant, trials]) => {
      const baseline = group.filter(row => row.variant === 'baseline');
      const pairs = [];
      for (const [block, rows] of Map.groupBy(trials, row => row.block)) {
        const a = stat(baseline.filter(row => row.block === block).map(duration)).p50;
        const b = stat(rows.map(duration)).p50;
        if (a !== null && b > 0) pairs.push(a / b);
      }
      return [variant, { latencyMs: stat(trials.map(duration)), blockRatios: pairs, pairedSpeedup: stat(pairs).p50,
        wonBlocks: pairs.filter(value => value > 1).length, stages: stages(trials),
        cache: Object.fromEntries(['hits', 'misses', 'evicted', 'logicalBytes'].map(name =>
          [name, stat(trials.map(row => row.metrics.cache?.[name]))])),
        loadedInputLatencyMs: stat(trials.filter(row => row.metrics.input?.duringPreparation).map(row => row.metrics.input.inputToFrameMs)),
        lateInputLatencyMs: stat(trials.filter(row => row.metrics.input?.duringPreparation === false).map(row => row.metrics.input.inputToFrameMs)) }];
    }))]));
}

try {
  if (campaign === 'cpu') await runCpu();
  else await browserRun();
} catch (error) {
  record({ outcome: 'failed', error: error.stack });
  console.error(error);
  process.exitCode = 1;
} finally {
  write('environment.json', environment);
  const offline = records.filter(row => row.phase === 'offline-compile');
  write('summary.json', { campaign, outcomes: records.map(row => row.outcome), scopes: summary(),
    offline: { timeMs: stat(offline.map(row => row.metrics.offlineMs)), bytes: stat(offline.map(row => row.metrics.bytes)) } });
}
