import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { root, walk } from './lib.mjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, channel: { type: 'string' }, software: { type: 'boolean' },
} });
const app = path.join(root, 'examples', 'asset-game');
const dist = path.join(app, 'dist');
assert.ok(existsSync(path.join(dist, 'index.html')), 'Build @voxkera/example-asset-game before benchmarking.');
const folder = path.join(root, 'artifacts', 'optimization', 'relay-timestep');
mkdirSync(folder, { recursive: true });
const out = mkdtempSync(path.join(folder, values.smoke ? 'smoke-' : 'run-'));
const blocks = values.smoke ? 1 : 7, probes = values.smoke ? 2 : 16;
const rates = [30, 60, 120], modes = ['variable', 'fixed'];
const viewport = { width: 800, height: 500 };
const channel = values.channel ?? (process.platform === 'win32' ? 'msedge' : undefined);
const args = ['--disable-frame-rate-limit', '--disable-gpu-vsync',
  ...(values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : process.platform === 'win32' ? ['--use-angle=d3d11'] : [])];
const sha = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
  'packages', 'examples/asset-game', 'scripts/benchmark-relay-timestep.mjs', 'tests/smoke-relay-timestep.ts',
  'package.json', 'package-lock.json').split('\0').filter(Boolean).sort();
const sourceSha256 = sha(files.map(file => `${file}\0${sha(readFileSync(path.join(root, file)))}\n`).join(''));
const build = Object.fromEntries(walk(dist).map(file => [
  path.relative(dist, file).split(path.sep).join('/'), sha(readFileSync(file)),
]));
const replay = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', 'tests/smoke-relay-timestep.ts', '--json'],
  { cwd: root, encoding: 'utf8' }));
const server = await preview({
  root: app, configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
});
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const rows = [];
let browser, renderer;

const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const p = q => sorted[Math.ceil(sorted.length * q) - 1];
  return { n: sorted.length, p50: p(.5), p95: p(.95), p99: p(.99), max: sorted.at(-1) };
};
const rotate = (values, n) => values.map((_, i) => values[(i + n) % values.length]);
const drain = page => page.evaluate(() => window.__relayTrace.drain());

async function trial(block, rate, mode) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`${origin}/?game-test=1&replay-trace=1&simulation=${mode}&frame-hz=${rate}`);
    await page.waitForFunction(() => document.body.dataset.gameReady && window.__relay?.state().ready);
    await page.locator('#game').focus();
    renderer ??= await page.evaluate(() => {
      const context = document.querySelector('#game').getContext('webgl2');
      const driver = context?.getExtension('WEBGL_debug_renderer_info');
      return driver ? context.getParameter(driver.UNMASKED_RENDERER_WEBGL) : context?.getParameter(context.RENDERER);
    });
    await page.waitForTimeout(300);
    await drain(page);
    const raw = [], inputs = [];
    for (let probe = 0; probe < probes; probe++) {
      // Input is phase-shifted relative to the frame schedule by reproducible, unequal waits.
      await page.waitForTimeout(28 + (probe * 13 + block * 7) % 35);
      await page.keyboard.down(probe % 2 === 0 ? 'KeyD' : 'KeyA');
      await page.waitForTimeout(110);
      await page.keyboard.up(probe % 2 === 0 ? 'KeyD' : 'KeyA');
      const trace = await drain(page);
      assert.equal(trace.dropped, 0);
      raw.push(...trace.events);
      const starts = trace.events.filter(event => event.phase === 'start' && event.operation === 'timestep-input');
      assert.equal(starts.length, 1, `${mode} ${rate} probe ${probe}: expected one trusted input`);
      const input = starts[0];
      const events = trace.events.filter(event => event.task === input.task);
      const simulated = events.find(event => event.phase === 'input-simulated');
      const presented = events.find(event => event.phase === 'input-presented');
      assert.ok(simulated && presented, `${mode} ${rate} probe ${probe}: input stages ${JSON.stringify(events)}`);
      assert.ok(input.eventAt <= input.at && input.at <= simulated.at && simulated.at <= presented.at);
      assert.ok(presented.tick >= simulated.tick && simulated.tickWallMs <= presented.at);
      const frame = trace.events.find(event => event.phase === 'simulation-frame' && event.at === presented.at && event.tick === presented.tick);
      assert.ok(frame, 'Presented input must correspond to the same frame and tick');
      inputs.push({ task: input.task, code: input.code, eventAt: input.eventAt, handlerAt: input.at,
        simulatedAt: simulated.at, tick: simulated.tick, tickWallMs: simulated.tickWallMs,
        presentedAt: presented.at, presentedTick: presented.tick, x: presented.x, z: presented.z,
        waitMs: input.at - input.eventAt, simulationWaitMs: simulated.at - input.at,
        presentationWaitMs: presented.at - simulated.at, totalMs: presented.at - input.eventAt });
    }
    assert.deepEqual(errors, []);
    const simulation = raw.filter(event => event.phase === 'simulation-frame');
    assert.ok(simulation.every(event => event.steps <= (mode === 'fixed' ? 4 : 1)
      && event.alpha >= 0 && event.alpha < 1));
    const frame = raw.filter(event => event.phase === 'frame');
    assert.ok(frame.length > probes);
    return { block, rate, mode, inputs, frame, simulation, longTasks: raw.filter(event => event.phase === 'long-task') };
  } finally { await page.close(); }
}

async function checkFixedGameplay() {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`${origin}/?game-test=1&simulation=fixed`);
    await page.waitForFunction(() => document.body.dataset.gameReady && window.__relay?.state().ready);
    const clickWorld = async (x, z) => {
      const position = await page.evaluate(({ x, z }) => window.__relay.project(x, z), { x, z });
      await page.mouse.click(position.x, position.y);
      await page.waitForFunction(({ x, z }) => {
        const p = window.__relay.state().position;
        return Math.hypot(p.x - x, p.z - z) < .15;
      }, { x, z });
    };
    const attachmentError = [];
    for (const [i, [x, z]] of [[-6, 4], [0, 5], [6, 4]].entries()) {
      await clickWorld(x, z);
      await page.keyboard.press('KeyE');
      await page.waitForFunction(i => window.__relay.state().carrying === i, i);
      const { point, anchor } = await page.evaluate(() => window.__relay.state());
      const error = Math.hypot(...point.map((value, j) => value - anchor[j]));
      assert.ok(error < 1e-6);
      attachmentError.push(error);
      await clickWorld(0, -5);
      await page.keyboard.press('KeyE');
      await page.waitForFunction(i => window.__relay.state().delivered.length === i + 1, i);
    }
    const won = await page.evaluate(() => window.__relay.state().won);
    assert.equal(won, true);
    assert.equal(await page.locator('#finish').isVisible(), true);
    await page.screenshot({ path: path.join(out, 'relay-fixed-complete.png') });
    await page.keyboard.press('KeyR');
    await page.waitForFunction(() => !window.__relay.state().won && window.__relay.state().ready);
    const reset = await page.evaluate(() => window.__relay.state());
    assert.deepEqual(reset.position, { x: 0, z: -5 });
    assert.equal(reset.carrying, null);
    assert.deepEqual(reset.delivered, []);
    assert.deepEqual(errors, []);
    return { won, deliveries: 3, attachmentError, restart: true };
  } finally { await page.close(); }
}

try {
  browser = await chromium.launch({ channel, headless: true, args });
  for (let block = 0; block < blocks; block++) {
    for (const [order, rate] of rotate(rates, block).entries()) {
      for (const mode of rotate(modes, block + order)) rows.push(await trial(block, rate, mode));
    }
    console.log(`V15 block ${block + 1}/${blocks} passed`);
  }
  const gameplay = await checkFixedGameplay();
  const cases = {};
  for (const rate of rates) for (const mode of modes) {
    const runs = rows.filter(row => row.rate === rate && row.mode === mode);
    const input = runs.flatMap(row => row.inputs);
    const frames = runs.flatMap(row => row.frame);
    const intervalMs = stats(frames.map(frame => frame.intervalMs).filter(Number.isFinite));
    cases[`${rate}-${mode}`] = {
      frameIntervalMs: intervalMs, actualMedianHz: 1000 / intervalMs.p50,
      frameCpuMs: stats(frames.map(frame => frame.durationMs)),
      inputMs: stats(input.map(event => event.totalMs)), handlerWaitMs: stats(input.map(event => event.waitMs)),
      simulationWaitMs: stats(input.map(event => event.simulationWaitMs)),
      presentationWaitMs: stats(input.map(event => event.presentationWaitMs)),
      droppedTicks: runs.flatMap(row => row.simulation).reduce((sum, frame) => sum + frame.droppedTicks, 0),
      longTasks: runs.reduce((sum, row) => sum + row.longTasks.length, 0),
    };
  }
  const paired = Object.fromEntries(rates.map(rate => {
    const variable = rows.filter(row => row.rate === rate && row.mode === 'variable');
    const fixed = rows.filter(row => row.rate === rate && row.mode === 'fixed');
    return [rate, variable.map((run, i) => {
      const base = stats(run.inputs.map(input => input.totalMs)).p95;
      const candidate = stats(fixed[i].inputs.map(input => input.totalMs)).p95;
      return { block: run.block, variableP95Ms: base, fixedP95Ms: candidate, deltaMs: candidate - base };
    })];
  }));
  const summary = { schemaVersion: 1, head: git('rev-parse', 'HEAD'), sourceSha256, build,
    timestamp: new Date().toISOString(), environment: { browser: browser.version(), channel, cpu: os.cpus()[0].model.trim(),
      os: os.version(), node: process.version, renderer, viewport, args }, blocks, probes, cases, paired, replay, gameplay };
  writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  writeFileSync(path.join(out, 'samples.ndjson'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  console.log(`V15 artifacts: ${out}`);
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
