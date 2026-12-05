import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { modelDiagnosticsReport } from '../examples/benchmark-support/model-diagnostics.ts';
import { root } from './lib.mjs';

const character = path.join(root, 'examples', 'character');
const output = path.join(root, 'artifacts', 'model-diagnostics');
const sessions = new WeakMap();
const profiles = [];
const launch = { channel: 'chrome', executablePath: process.env.VOXKERA_CHROME };
const softwareGpu = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const fixture = await readFile(path.join(character, 'public', 'characters', 'black-gold-knight.json'), 'utf8');
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = { commit: git(['rev-parse', 'HEAD']), dirty: Boolean(git(['status', '--porcelain'])) };
await mkdir(output, { recursive: true });
const assertions = modelDiagnosticsReport('fixture', undefined, {
  batch: 'unique', count: 2, pipeline: 'worker-2', outcome: 'cancelled', timeOrigin: 1000,
  startedAt: 12, settledAt: 25, requestedInputPhase: 'start',
  jobs: [{ model: 'completed-fixture', compileMs: 0, worker: {
    dispatchedAt: 1014, preparedAt: 1016, queueMs: 2, transportMs: 0, inputBytes: 3, outputBytes: 9,
  } }],
});
assert.deepEqual(assertions.jobs[0].preparation.compileMs, { status: 'measured', value: 0 });
assert.deepEqual(assertions.jobs[0].transport, { status: 'measured', value: {
  receivedAt: 16, durationMs: 0, inputBytes: 3, outputBytes: 9,
} });
assert.deepEqual(assertions.jobs[0].queue, { status: 'measured', value: { enqueuedAt: 12, dispatchedAt: 14, durationMs: 2 } });
assert.deepEqual(assertions.jobs[1], { index: 1, status: 'unavailable' });
assert.deepEqual(assertions.timeline.readyAt, { status: 'unavailable' });

const site = await preview({ root: character, configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
const origin = `http://127.0.0.1:${site.httpServer.address().port}`;
let browser;
try {
  browser = await chromium.launch({ ...launch, args: ['--enable-blink-features=WebMCP,WebMCPTesting', ...softwareGpu] });
  const browserVersion = browser.version();
  const reports = [];

  await checkPage('', async ({ page }) => {
    assert.equal(await page.evaluate(() => typeof window.__voxkeraModelDiagnostics), 'undefined');
    assert.equal(await page.locator('[data-model-diagnostics-report]').count(), 0);
    assert.deepEqual(await listNative(page), []);
  });

  await checkPage('&model-diagnostics=read', async ({ page, calls }) => {
    assert.deepEqual(await listNative(page), ['get_input_latency', 'get_pipeline_snapshot']);
    assert.deepEqual(await direct(page, 'get_pipeline_snapshot'), { error: 'no_operation' });
    assert.deepEqual(await direct(page, 'run_benchmark', { scenario: 'shared-16' }), { error: 'diagnostics_disabled' });
    assert.deepEqual(await direct(page, 'capture_cpu_profile', { scenario: 'shared-16' }), { error: 'diagnostics_disabled' });
    assert.deepEqual(await direct(page, 'cancel_benchmark'), { error: 'diagnostics_disabled' });
    assert.deepEqual(calls, { input: 0, profile: 0 });
    await page.evaluate(async fixture => {
      await window.__voxkeraModelBatch.setSources([fixture]);
      await window.__voxkeraModelBatch.run(16, 'shared', false);
    }, fixture);
    const report = await compareReaders(page);
    assert.equal(report.outcome, 'completed');
    assert.deepEqual(report.scenario, { batch: 'shared', count: 16 });
    assert.equal(report.jobs.length, 1);
    assert.equal(report.jobs[0].status, 'measured');
    assert.ok(report.jobs[0].publication.spawnWaitMs.value >= 0);
    assert.equal(calls.input, 1);
    assert.equal(calls.profile, 0);
    reports.push(report);
  });

  await checkPage('&model-diagnostics=1', async ({ page, calls }) => {
    assert.deepEqual(await listNative(page), ['capture_cpu_profile', 'get_input_latency', 'get_pipeline_snapshot', 'run_benchmark']);
    assert.deepEqual(await direct(page, 'run_benchmark', { scenario: 'invalid' }), { error: 'invalid_scenario' });
    const worker = page.waitForEvent('worker');
    await page.getByRole('button', { name: 'Run benchmark' }).click();
    await worker;
    assert.deepEqual(await direct(page, 'run_benchmark', { scenario: 'shared-16' }), { error: 'operation_in_progress' });
    assert.deepEqual(await direct(page, 'cancel_benchmark'), { status: 'cancelling' });
    await page.waitForFunction(() => window.__voxkeraModelDiagnostics.get_pipeline_snapshot().outcome === 'cancelled');
    const cancelled = await compareReaders(page);
    assert.equal(cancelled.failure, 'AbortError');
    assert.equal(cancelled.timeline.readyAt.status, 'unavailable');
    assert.ok(cancelled.jobs.some(job => job.status === 'unavailable'));
    assert.deepEqual(cancelled.queue.settlement.value, emptyQueue());
    reports.push(cancelled);

    const completed = await native(page, 'run_benchmark', { scenario: 'unique-16' });
    assert.deepEqual(completed, await compareReaders(page));
    assert.equal(completed.outcome, 'completed');
    assert.notEqual(completed.operationId, cancelled.operationId);
    assert.equal(completed.jobs.length, 16);
    assert.ok(completed.jobs.every(job => job.status === 'measured' && job.transport.value.outputBytes > 0));
    assert.ok(completed.jobs.every(({ queue, transport }) =>
      queue.value.enqueuedAt >= completed.timeline.startedAt - 0.01 && transport.value.receivedAt >= queue.value.dispatchedAt));
    assert.ok(completed.jobs.every(({ transport, publication }) =>
      transport.value.receivedAt <= publication.templateReadyAt.value && publication.templateReadyAt.value <= publication.spawnReadyAt.value));
    assert.ok(completed.input.eventAt.value <= completed.input.handledAt.value);
    assert.ok(completed.input.handledAt.value <= completed.input.renderedAt.value);
    assert.equal(completed.input.handlerWaitMs.value, completed.input.handledAt.value - completed.input.eventAt.value);
    assert.deepEqual(completed.queue.settlement.value, emptyQueue());
    reports.push(completed);

    const capture = await native(page, 'capture_cpu_profile', { scenario: 'shared-16' });
    assert.deepEqual(capture.report, await compareReaders(page));
    assert.equal(capture.report.outcome, 'completed');
    assert.equal(calls.profile, 2);
    assert.ok(capture.profile.samples > 0);
    const raw = JSON.parse(await readFile(path.join(output, capture.profile.artifact), 'utf8'));
    assert.deepEqual(profiles, [{ operationId: capture.report.operationId, ...capture.profile }]);
    assert.equal(raw.samples.length, capture.profile.samples);
    reports.push(capture.report);
  });

  await checkPage('&model-diagnostics=1', async ({ page }) => {
    assert.deepEqual(await direct(page, 'capture_cpu_profile', { scenario: 'shared-16' }), { error: 'cpu_profiler_unavailable' });
    const sync = await direct(page, 'run_benchmark', { scenario: 'shared-16' });
    assert.deepEqual(sync, await compareReaders(page));
    assert.equal(sync.outcome, 'completed');
    assert.equal(sync.jobs[0].transport.status, 'not-applicable');
    assert.equal(sync.jobs[0].queue.status, 'not-applicable');
    assert.equal(sync.input.eventAt.status, 'unavailable');
    reports.push(sync);

    await page.evaluate(async () => {
      await window.__voxkeraModelBatch.setSources(['invalid fixture']);
      await window.__voxkeraModelBatch.run(16, 'shared', false).catch(() => {});
    });
    const failed = await compareReaders(page);
    assert.equal(failed.outcome, 'failed');
    assert.equal(failed.jobs[0].status, 'unavailable');
    reports.push(failed);
  }, { workers: false, profiler: false, input: false });

  await browser.close();
  browser = await chromium.launch({ ...launch, args: ['--disable-blink-features=WebMCP,WebMCPTesting', ...softwareGpu] });
  await checkPage('&model-diagnostics=read', async ({ page }) => {
    assert.equal(await page.evaluate(() => typeof document.modelContext), 'undefined');
    await page.evaluate(async fixture => {
      await window.__voxkeraModelBatch.setSources([fixture]);
      await window.__voxkeraModelBatch.run(16, 'shared', false);
    }, fixture);
    const snapshot = await direct(page, 'get_pipeline_snapshot');
    assert.equal(snapshot.outcome, 'completed');
    assert.deepEqual(snapshot, JSON.parse(await page.locator('[data-model-diagnostics-report]').textContent()));
  }, { workers: false, profiler: false });

  await writeFile(path.join(output, 'reports.json'), JSON.stringify({ browser: browserVersion, reports, profiles }, null, 2));
  console.log(`PASS Diagnostics Core on Chrome ${browserVersion}: DOM/CDP/WebMCP parity, no-WebMCP fallback, read-only gate, Worker cancellation/recovery, CPU capture, sync and failed outcomes`);
} finally {
  try { await browser?.close(); }
  finally { await new Promise(resolve => site.httpServer.close(resolve)); }
}

async function checkPage(route, check, { workers = true, profiler = true, input = true } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  const calls = { input: 0, profile: 0 };
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure()?.errorText}`));
  try {
    if (input) await page.exposeBinding('__voxkeraDriveInput', () => {
      calls.input++;
      return page.keyboard.press('KeyD');
    });
    if (profiler) {
      const session = await page.context().newCDPSession(page);
      await page.exposeBinding('__voxkeraModelCpuProfiler', async (_, request) => {
        calls.profile++;
        if (request.step === 'start') {
          await session.send('Profiler.enable');
          await session.send('Profiler.start');
          return null;
        }
        const { profile } = await session.send('Profiler.stop');
        await session.send('Profiler.disable');
        const reference = { artifact: 'renderer.cpuprofile', samples: profile.samples.length };
        await writeFile(path.join(output, reference.artifact), JSON.stringify(profile));
        profiles.push({ operationId: request.operationId, ...reference });
        return reference;
      });
    }
    await page.goto(`${origin}/?model-benchmark=batch&webmcp=1${workers ? '&runtime-model-pipeline=worker-2' : ''}${route}`);
    await page.waitForFunction(() => window.__voxkeraModelBatch);
    await check({ page, calls });
    assert.deepEqual(errors, []);
  } finally { await page.context().close(); }
}

function listNative(page) {
  return page.evaluate(async () => (await document.modelContext.getTools()).map(tool => tool.name).sort());
}
async function direct(page, name, args) {
  let session = sessions.get(page);
  if (!session) {
    session = await page.context().newCDPSession(page);
    sessions.set(page, session);
  }
  const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
    expression: `window.__voxkeraModelDiagnostics[${JSON.stringify(name)}](${JSON.stringify(args)})`,
    awaitPromise: true, returnByValue: true,
  });
  assert.ok(!exceptionDetails, exceptionDetails?.exception?.description);
  return result.value;
}
function native(page, name, args = {}) {
  return page.evaluate(async ({ name, args }) => {
    const context = document.modelContext;
    const tool = (await context.getTools()).find(tool => tool.name === name);
    return JSON.parse(await context.executeTool(tool, args));
  }, { name, args });
}

async function compareReaders(page) {
  const snapshot = await direct(page, 'get_pipeline_snapshot');
  assert.equal(snapshot.version, 1);
  assert.deepEqual(snapshot.revision, { status: 'measured', value: revision });
  assert.ok(snapshot.timeline.settledAt >= snapshot.timeline.startedAt);
  assert.deepEqual(snapshot, JSON.parse(await page.locator('[data-model-diagnostics-report]').textContent()));
  assert.deepEqual(snapshot, await native(page, 'get_pipeline_snapshot'));
  const { version, operationId, clock, input } = snapshot;
  assert.deepEqual({ version, operationId, clock, input }, await direct(page, 'get_input_latency'));
  assert.deepEqual({ version, operationId, clock, input }, await native(page, 'get_input_latency'));
  return snapshot;
}

function emptyQueue() {
  return { waiting: 0, preparing: 0, preparedCount: 0, preparedBytes: 0, sourceBytes: 0,
    reservedBytes: 0, spawning: 0, awaitingPublication: 0 };
}
