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
import { heightCases, heightfieldId } from './heightfield.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({ options: {
  extended: { type: 'boolean' }, seed: { type: 'string', default: '417' },
  channel: { type: 'string', default: 'msedge' }, 'unsafe-webgpu': { type: 'boolean' },
  'require-webgpu': { type: 'boolean' }, 'runtime-dist': { type: 'string' },
} });
const seed = Number(values.seed);
assert.match(values.seed, /^\d+$/);
assert.ok(seed >= 0 && seed <= 0xffffffff, 'Seed must fit uint32');
const destination = path.join(root, 'artifacts/h23/browser');
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, values.extended ? 'extended-' : 'smoke-'));
const trace = path.join(out, 'cases.ndjson');
const browserRoot = path.join(root, 'research/h23');
const runtimeDist = values['runtime-dist'] && path.resolve(values['runtime-dist']);
const outDir = path.join(out, 'dist');
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const previewOptions = { configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } };
const args = values['unsafe-webgpu'] ? ['--enable-unsafe-webgpu'] : [];

await build({ root: browserRoot, configFile: false, logLevel: 'error',
  build: { outDir, rollupOptions: { input: path.join(browserRoot, 'browser.html') } } });
const browserServer = await preview({ ...previewOptions, root: browserRoot, build: { outDir } });
const url = server => `http://127.0.0.1:${server.httpServer.address().port}`;
const close = server => server && new Promise(resolve => server.httpServer.close(resolve));
const summary = {
  study: 'H23', scope: values.extended ? 'extended' : 'smoke', revision: git('rev-parse', 'HEAD'), seed,
  dirty: Boolean(git('status', '--short')),
  shaderSha256: digest(readFileSync(path.join(root, 'research/v14/terrain.wgsl'))),
  heightfield: { contract: heightfieldId, status: 'pending', adapter: null, passed: 0, failed: 0, residentPassed: 0 },
  runtimeLifecycle: { contract: 'runtime-model-abort-publication/v1', status: runtimeDist ? 'pending' : 'not-run', checks: [] },
  platform: { os: os.version(), cpu: os.cpus()[0].model.trim(), node: process.version },
};
let browser;
let runtimeServer;

function record(row) {
  appendFileSync(trace, JSON.stringify(row) + '\n');
}

function pending(state) {
  return state.active + state.waiting + state.preparedBytes + state.sourceBytes + state.spawning + state.publication.queuedSteps;
}

async function runtimeChecks() {
  const sources = ['black-gold-knight', 'copper-owl', 'warden', 'lantern-beetle'].map(name =>
    readFileSync(path.join(runtimeDist, 'characters', name + '.json'), 'utf8'));
  summary.runtimeLifecycle.sources = sources.map(digest);
  runtimeServer = await preview({ ...previewOptions, root: path.join(root, 'examples/character'), build: { outDir: runtimeDist } });
  for (const workers of values.extended ? [2, 4] : [2]) {
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.exposeFunction('__voxkeraDriveInput', () => page.keyboard.press('KeyD'));
      await page.goto(`${url(runtimeServer)}/?model-benchmark=batch&runtime-model-pipeline=worker-${workers}`);
      await page.waitForFunction(() => window.__voxkeraModelBatch);
      await page.evaluate(texts => window.__voxkeraModelBatch.setSources(texts), [...sources, ...sources]);
      const aborted = await page.evaluate(() => window.__voxkeraModelBatch.cancelRuntime(false));
      assert.ok(aborted.active.active > 0 && aborted.settled.length === 8);
      assert.ok(aborted.settled.every(state => state === 'rejected'));
      assert.deepEqual(aborted.after, aborted.before);
      assert.equal(pending(aborted.state), 0);
      record({ check: 'runtime-in-flight-abort', workers, aborted });
      summary.runtimeLifecycle.checks.push(`worker-${workers}/abort`);

      const recovered = await page.evaluate(() => window.__voxkeraModelBatch.run(1, 'shared', true));
      assert.equal(recovered.remainingInstances, 0);
      assert.deepEqual(recovered.afterDisposal, aborted.before);
      assert.ok(recovered.output);
      record({ check: 'runtime-recovery-same-pipeline', workers, output: recovered.output, after: recovered.afterDisposal });
      summary.runtimeLifecycle.checks.push(`worker-${workers}/same-pipeline-recovery`);

      const disposed = await page.evaluate(() => window.__voxkeraModelBatch.cancelRuntime(true));
      assert.ok(disposed.active.active > 0 && disposed.disposed && disposed.settled.length === 8);
      assert.ok(disposed.settled.every(state => state === 'rejected'));
      assert.ok(Object.values(disposed.after).every(value => value === 0));
      assert.equal(pending(disposed.state), 0);
      assert.equal(disposed.state.workersStarted, disposed.state.workersStopped);
      assert.deepEqual(errors, []);
      record({ check: 'runtime-scene-dispose', workers, disposed });
      summary.runtimeLifecycle.checks.push(`worker-${workers}/scene-dispose`);
    } finally { await page.context().close(); }
  }
  summary.runtimeLifecycle.status = 'pass';
}

try {
  browser = await chromium.launch({ channel: values.channel, headless: true, args });
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  await cdp.detach();
  Object.assign(summary.platform, { browser: browser.version(), channel: values.channel, args, gpu: gpu.devices,
    featureStatus: gpu.featureStatus.webgpu });
  const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url(browserServer) + '/browser.html');
    await page.waitForFunction(() => window.runH23Heightfield);
    const grouped = Map.groupBy(heightCases(values.extended ? 1000 : 20, seed), input => input.side);
    const trials = [...grouped].map(([side, inputs]) => ({ side, resident: false, seeds: inputs.map(input => input.seed) }));
    trials.push(...[1, 8, 16].map(side => ({ side, resident: true, seeds: [seed] })));
    for (const trial of trials) {
      const result = await page.evaluate(input => window.runH23Heightfield(input), trial);
      if (result.status === 'unsupported') {
        summary.heightfield.status = 'unsupported';
        summary.heightfield.reason = result.reason;
        break;
      }
      summary.heightfield.adapter ??= result.adapter;
      for (const row of result.rows) {
        record({ ...row, backend: trial.resident ? 'wgsl-resident' : 'wgsl-readback' });
        if (row.status === 'fail') summary.heightfield.failed++;
        else if (trial.resident) summary.heightfield.residentPassed++;
        else summary.heightfield.passed++;
      }
      assert.deepEqual(result.errors, []);
    }
    assert.deepEqual(errors, []);
    if (summary.heightfield.status === 'pending') {
      summary.heightfield.status = summary.heightfield.failed ? 'fail' : 'pass';
      if (!summary.heightfield.failed) {
        assert.equal(summary.heightfield.passed, values.extended ? 1044 : 64);
        assert.equal(summary.heightfield.residentPassed, 3);
      }
    }
    if (values['require-webgpu']) {
      assert.equal(summary.heightfield.adapter?.isFallbackAdapter, false, 'A physical WebGPU adapter is required');
      assert.ok(!JSON.stringify(summary.heightfield.adapter).match(/swiftshader|software|llvmpipe|warp/i), 'Software adapter rejected');
    }
    assert.notEqual(summary.heightfield.status, 'fail');
  } finally { await page.context().close(); }
  if (runtimeDist) await runtimeChecks();
} catch (error) {
  if (summary.heightfield.status === 'pending') summary.heightfield.status = 'fail';
  else if (summary.runtimeLifecycle.status === 'pending') summary.runtimeLifecycle.status = 'fail';
  summary.error = String(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await close(runtimeServer);
  await close(browserServer);
  writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify({ output: out, ...summary }, null, 2));
}
