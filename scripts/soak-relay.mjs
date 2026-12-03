import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { createBrowserMemoryProbe } from './browser-memory.mjs';
import { root, walk } from './lib.mjs';

const { values } = parseArgs({ options: {
  seconds: { type: 'string' }, smoke: { type: 'boolean' }, mobile: { type: 'boolean' },
  channel: { type: 'string' }, software: { type: 'boolean' }, output: { type: 'string' },
} });
const seconds = Number(values.seconds ?? (values.smoke ? 1 : 1800));
assert.ok(Number.isSafeInteger(seconds) && seconds > 0, '--seconds must be a positive integer');
const mobile = Boolean(values.mobile);
const device = mobile ? { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
  : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
const app = path.join(root, 'examples/asset-game');
const dist = path.join(app, 'dist');
const fixture = { name: 'studio-owl.json', mimeType: 'application/json', buffer: readFileSync(path.join(dist, 'assets/studio-owl.json')) };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const assetHash = sha(fixture.buffer);
const files = Object.fromEntries(walk(dist).map(file => [path.relative(dist, file).split(path.sep).join('/'), sha(readFileSync(file))]));
const commitAtRun = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const scriptHashes = Object.fromEntries(['scripts/soak-relay.mjs', 'scripts/browser-memory.mjs', 'package-lock.json']
  .map(file => [file, sha(readFileSync(path.join(root, file)))]));
const parent = path.resolve(root, values.output ?? 'artifacts/optimization/relay-soak');
mkdirSync(parent, { recursive: true });
const output = mkdtempSync(path.join(parent, 'run-'));
const record = row => appendFileSync(path.join(output, 'trace.ndjson'), JSON.stringify(row) + '\n');
const target = seconds * 1_000;
const args = values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
const server = await preview({
  root: app, configFile: false, logLevel: 'silent',
  preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
});
let browser, memory;
try {
  browser = await chromium.launch({ channel: values.channel, headless: true, args });
  const devtools = await browser.newBrowserCDPSession();
  const { gpu } = await devtools.send('SystemInfo.getInfo');
  await devtools.detach();
  const page = await browser.newPage(device);
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('requestfailed', request => errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?game-test=1&replay-trace=1`);
  memory = await createBrowserMemoryProbe(browser, page);
  let latestTask = 0, round = 0, timeOrigin, events = [];
  const phases = {};
  const memorySamples = [];
  const metrics = new Map();
  let gameStartedAt;
  const sample = (name, value) => {
    assert.ok(Number.isFinite(value) && value >= 0, name);
    if (!metrics.has(name)) metrics.set(name, []);
    metrics.get(name).push(value);
  };
  const drain = async () => {
    const batch = await page.evaluate(() => window.__relayTrace.drain());
    timeOrigin = batch.timeOrigin;
    assert.equal(batch.dropped, 0, 'Lost browser trace events');
    events.push(...batch.events);
    assert.deepEqual(errors, []);
  };
  async function complete(operation, terminal = 'ready-render') {
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      await drain();
      const start = events.find(event => event.phase === 'start' && event.operation === operation && event.task > latestTask);
      if (start) {
        const trace = events.filter(event => event.task === start.task);
        assert.ok(!trace.some(event => ['failed', 'cancelled', 'superseded'].includes(event.phase)), JSON.stringify(trace));
        if (trace.at(-1).phase === terminal) {
          latestTask = start.task;
          if (gameStartedAt !== undefined) sample(`${operation}.${terminal}Ms`, trace.at(-1).at - start.at);
          phases[operation] = (phases[operation] ?? 0) + 1;
          return trace.find(event => event.phase === 'accepted') ?? trace.at(-1);
        }
      }
      await delay(20);
    }
    throw new Error(`Timed out waiting for ${operation} in round ${round}`);
  }
  const counts = event => Object.fromEntries(['meshes','nodes','materials','geometries','instances','coreInstances']
    .map(key => [key, event[key]]));
  const state = () => page.evaluate(() => window.__relay.state());
  const snapshot = async label => {
    const at = performance.now();
    const sample = { operation: 'memory', label, round, elapsedMs: gameStartedAt === undefined ? 0 : at - gameStartedAt,
      visibility: await page.evaluate(() => document.visibilityState), ...(await memory.snapshot()) };
    assert.equal(sample.visibility, 'visible');
    memorySamples.push(sample);
    record(sample);
  };
  const flush = async (label, measured) => {
    await drain();
    const inputs = new Map(events.filter(event => event.phase === 'start' && event.operation === 'input').map(event => [event.task, event]));
    for (const event of events) {
      if (measured && event.phase === 'frame') {
        if (event.intervalMs !== undefined) {
          sample('frame.intervalMs', event.intervalMs);
          sample(`frame.${performance.now() - gameStartedAt < target / 2 ? 'early' : 'late'}.intervalMs`, event.intervalMs);
        }
        sample('frame.renderCallMs', event.durationMs);
      }
      if (measured && event.phase === 'long-task') sample('longTask.durationMs', event.durationMs);
      if (measured && event.phase === 'input-rendered' && inputs.has(event.task)) {
        sample('input.eventToRenderMs', event.at - inputs.get(event.task).eventAt);
      }
    }
    record({ operation: 'trace', label, round, timeOrigin, events });
    events = [];
  };
  async function go(x, z) {
    const point = await page.evaluate(({ x, z }) => window.__relay.project(x, z), { x, z });
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, point);
    assert.equal(hit, 'game', `World target (${x},${z}) mapped to ${hit}`);
    if (mobile) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
    await page.waitForFunction(({ x, z }) => {
      const position = window.__relay.state().position;
      return Math.hypot(position.x - x, position.z - z) < .15;
    }, { x, z });
  }
  const interact = () => mobile ? page.locator('#interact').tap() : page.keyboard.press('KeyE');
  console.log(`Copper Relay ${mobile ? 'mobile emulation' : 'desktop'} soak for ${seconds}s. Evidence: ${output}`);
  await complete('startup');
  await page.locator('#asset-import').setInputFiles(fixture);
  const baseline = counts(await complete('import'));
  assert.equal(baseline.instances, 3);
  assert.equal(baseline.coreInstances, 3);
  await flush('warmup', false);
  await snapshot('start');
  let nextSample = 60_000;
  gameStartedAt = performance.now();
  do {
    round++;
    const began = performance.now();
    const cells = [[-6, 4], [0, 5], [6, 4]];
    const order = round % 2 ? [0, 1, 2] : [2, 1, 0];
    for (const [index, cell] of order.entries()) {
      await go(...cells[cell]);
      await interact();
      const carrying = await state();
      assert.equal(carrying.carrying, cell);
      assert.ok(Math.hypot(...carrying.point.map((value, dimension) => value - carrying.anchor[dimension])) < 1e-6);
      await go(0, -5);
      await interact();
      assert.equal((await state()).delivered.length, index + 1);
    }
    assert.equal((await state()).won, true);
    await page.locator('#play-again').click();
    assert.deepEqual(counts(await complete('restart')), baseline);
    await page.locator('#asset-import').setInputFiles(fixture);
    const imported = await complete('import');
    assert.equal(imported.hash, assetHash);
    assert.deepEqual(counts(imported), baseline);
    const ready = await state();
    assert.equal(ready.geometryShared, true);
    assert.deepEqual(ready.delivered, []);
    await flush('round', true);
    const elapsedMs = performance.now() - gameStartedAt;
    record({ operation: 'round', round, elapsedMs, durationMs: performance.now() - began, resources: baseline });
    if (elapsedMs >= nextSample) {
      await snapshot('steady');
      console.log(`Copper Relay ${(elapsedMs / 1000).toFixed(0)}/${seconds}s, ${round} complete rounds`);
      nextSample += 60_000;
    }
  } while (performance.now() - gameStartedAt < target);
  const elapsedMs = performance.now() - gameStartedAt;
  await snapshot('end-before-gc');
  await memory.collectGarbage();
  await delay(1_000);
  await snapshot('end-after-gc');
  await page.evaluate(() => window.__relay.dispose());
  const released = counts(await complete('dispose', 'disposed'));
  assert.deepEqual(released, Object.fromEntries(Object.keys(baseline).map(key => [key, 0])));
  await flush('diagnostic-cleanup', false);
  await snapshot('disposed');
  const statistics = Object.fromEntries([...metrics].map(([key, values]) => {
    values.sort((a, b) => a - b);
    const p = q => values[Math.ceil(q * values.length) - 1];
    return [key, { n: values.length, p50: p(.5), p95: p(.95), p99: p(.99), max: values.at(-1) }];
  }));
  const summary = { schemaVersion: 1, recordedAt: new Date().toISOString(), commitAtRun, scriptHashes, files, assetHash,
    seconds, elapsedMs, mobileEmulation: mobile, device, rounds: round, phases, baseline, released, metrics: statistics, memory: memorySamples,
    environment: { browser: browser.version(), channel: values.channel ?? 'playwright', node: process.version,
      os: os.version(), cpu: os.cpus()[0]?.model, args, glRenderer: gpu.auxAttributes?.glRenderer } };
  writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`Copper Relay soak passed, ${round} complete rounds. Evidence: ${output}`);
} catch (error) {
  console.error(`Partial evidence: ${output}`);
  throw error;
} finally {
  try { await memory?.close(); await browser?.close(); }
  finally { await new Promise(resolve => server.httpServer.close(resolve)); }
}
