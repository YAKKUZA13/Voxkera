import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { root, walk } from './lib.mjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, channel: { type: 'string' }, 'unsafe-webgpu': { type: 'boolean' }, output: { type: 'string' },
} });
const settings = { blocks: values.smoke ? 1 : 7, repeats: values.smoke ? 5 : 12, sizes: [16, 128, 256],
  seed: 431, gate: { metric: 'wallMs median paired against CPU', medianRatio: 1.10, faster: 6 } };
const destination = path.resolve(root, values.output ?? 'artifacts/optimization/terrain-compute');
mkdirSync(destination, { recursive: true });
const out = mkdtempSync(path.join(destination, values.smoke ? 'smoke-' : 'run-'));
const source = path.join(root, 'research/v14');
const outDir = path.join(out, 'dist');
const digest = data => createHash('sha256').update(data).digest('hex');
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const head = git(['rev-parse', 'HEAD']);
const inputs = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
  'research/v14', 'examples/terrain/src/world.ts', 'scripts/benchmark-terrain-compute.mjs', 'package.json', 'package-lock.json'])
  .split('\0').filter(Boolean).sort();
const sourceFiles = Object.fromEntries(inputs.map(file => [file, digest(readFileSync(path.join(root, file)))]));
const sourceHash = digest(inputs.map(file => `${file}\0${sourceFiles[file]}\n`).join(''));
await build({ root: source, configFile: false, logLevel: 'error', build: { outDir, emptyOutDir: false } });
const buildFiles = Object.fromEntries(walk(outDir).map(file => [path.relative(outDir, file).replaceAll(path.sep, '/'), digest(readFileSync(file))]));
const server = await preview({ root: source, configFile: false, logLevel: 'silent', build: { outDir }, preview: { host: '127.0.0.1', port: 0 } });
const url = `http://127.0.0.1:${server.httpServer.address().port}/`;
const trace = path.join(out, 'samples.ndjson');
const channel = values.channel ?? 'msedge';
const args = values['unsafe-webgpu'] ? ['--enable-unsafe-webgpu'] : [];
const modes = ['cpu', 'readback', 'resident'];

function stats(values) {
  if (!values.length) return null;
  assert.ok(values.every(Number.isFinite));
  const sorted = values.toSorted((a, b) => a - b);
  const p = quantile => sorted[Math.ceil(sorted.length * quantile) - 1];
  return { n: sorted.length, p50: p(.5), p95: p(.95), p99: p(.99), max: sorted.at(-1) };
}

function columns(rows) {
  const keys = new Set(rows.flatMap(row => Object.keys(row).filter(key => key !== 'frame')));
  return Object.fromEntries([...keys].map(key => [key, stats(rows.map(row => row[key]).filter(Number.isFinite))]));
}

function summarize(blocks) {
  return Object.fromEntries(settings.sizes.map(side => {
    const observations = {};
    for (const mode of modes) {
      const runs = blocks.map(block => block.find(row => row.side === side && row.mode === mode)).filter(row => row?.available);
      if (!runs.length) continue;
      const baseline = blocks.map(block => block.find(row => row.side === side && row.mode === 'cpu'));
      const all = runs.flatMap(row => row.samples), input = runs.flatMap(row => row.inputs);
      const ratios = runs.map((row, i) => stats(baseline[i].samples.map(item => item.wallMs)).p50 / stats(row.samples.map(item => item.wallMs)).p50);
      const faster = ratios.filter(ratio => ratio > 1).length;
      observations[mode] = { setupMs: stats(runs.map(row => row.setupMs)), cold: columns(runs.map(row => row.first)),
        steady: columns(all), input: columns(input), inputAtPhases: Object.fromEntries([...new Set(input.map(row => row.phase))]
          .map(phase => [phase, columns(input.filter(row => row.phase === phase))])),
        ratios, faster, clearsGate: faster >= settings.gate.faster && stats(ratios).p50 >= settings.gate.medianRatio,
        proof: runs[0].proof, footprint: runs[0].footprint, environment: runs[0].environment };
    }
    return [side, observations];
  }));
}

let browser;
try {
  browser = await chromium.launch({ channel, headless: true, args });
  const cdp = await browser.newBrowserCDPSession();
  const system = await cdp.send('SystemInfo.getInfo');
  await cdp.detach();
  const environment = { browser: browser.version(), channel, args, node: process.version, os: os.version(),
    cpu: os.cpus()[0].model.trim(), gpu: system.gpu.devices.map(({ vendorId, deviceId, vendorString, deviceString, driverVersion }) =>
      ({ vendorId, deviceId, vendorString, deviceString, driverVersion })), featureStatus: system.gpu.featureStatus };
  const fallbackContext = await browser.newContext();
  let noWebGpu;
  try {
    await fallbackContext.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
    const page = await fallbackContext.newPage();
    await page.goto(url);
    noWebGpu = await page.evaluate(() => window.testTerrainFallback(false, 'webgpu-unavailable'));
  } finally { await fallbackContext.close(); }
  const blocks = [];
  for (let block = 0; block < settings.blocks; block++) {
    const rows = [];
    for (const side of settings.sizes) {
      const order = modes.map((_, i) => modes[(i + block) % modes.length]);
      for (const mode of order) {
        const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        try {
          await page.goto(url);
          await page.bringToFront();
          const running = page.evaluate(options => window.runTerrainCompute(options), { mode, side, seed: settings.seed, repeats: settings.repeats });
          // Wait for either the measured part of the run or a capability error.
          const early = await Promise.race([
            running.then(() => true),
            page.waitForFunction(() => window.terrainComputeSampling(), null, { polling: 10, timeout: 10000 }).then(() => false),
          ]);
          if (!early) {
            await page.keyboard.press('KeyD');
            await Promise.race([running, new Promise(resolve => setTimeout(resolve, 28))]);
            if (await page.evaluate(() => window.terrainComputeSampling())) await page.keyboard.press('KeyD');
          }
          const result = await running;
          assert.deepEqual(errors, [], `${side} ${mode}`);
          if (!result.available) throw new Error(`${mode} WebGPU adapter is unavailable. WebGL fallback proof: ${JSON.stringify(noWebGpu)}`);
          assert.ok(result.inputs.length, `${side} ${mode}: missing trusted input`);
          rows.push(result);
          appendFileSync(trace, JSON.stringify({ block, ...result }) + '\n');
        } finally { await page.context().close(); }
      }
      const passed = rows.filter(row => row.side === side);
      for (const row of passed) {
        assert.deepEqual(row.proof, passed[0].proof, `${side} ${row.mode} audit hashes`);
        assert.deepEqual(row.nextProof, passed[0].nextProof, `${side} ${row.mode} next seed hashes`);
        assert.deepEqual(row.proof, blocks[0]?.find(previous => previous.side === side).proof ?? row.proof, `${side} deterministic replay`);
        if (side === 16) assert.deepEqual(row.proof, noWebGpu.proof, 'unavailable WebGPU fallback draws same world');
      }
    }
    blocks.push(rows);
    console.log(`V14 block ${block + 1}/${settings.blocks} passed`);
  }
  const fallback = { noWebGpu };
  for (const mode of ['readback', 'resident']) {
    const page = await browser.newPage();
    try {
      await page.goto(url);
      fallback[mode] = await page.evaluate(resident => window.testTerrainFallback(resident, 'destroyed'), mode === 'resident');
      assert.deepEqual(fallback[mode].proof, noWebGpu.proof, `${mode} loss fallback draws same world`);
    } finally { await page.context().close(); }
  }
  appendFileSync(trace, JSON.stringify({ fallback }) + '\n');
  writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ schemaVersion: 1, recordedAt: new Date().toISOString(), head,
    sourceHash, sourceFiles, buildFiles, settings, environment, fallback, cases: summarize(blocks) }, null, 2) + '\n');
  console.log(`V14 artifacts: ${out}`);
} finally {
  try { await browser?.close(); } finally { await new Promise(resolve => server.httpServer.close(resolve)); }
}
