import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { root, walk } from '../../scripts/lib.mjs';

const { values } = parseArgs({ options: {
  smoke: { type: 'boolean' }, channel: { type: 'string' }, software: { type: 'boolean' },
} });
const blocks = values.smoke ? 1 : 7, warmup = values.smoke ? 1 : 2, repeats = values.smoke ? 2 : 6;
const viewport = { width: 1280, height: 800 };
const profiles = [{ id: 'mixed-16x1', side: 16, count: 1 }, { id: 'mixed-32x4', side: 32, count: 4 },
  { id: 'mixed-64x1', side: 64, count: 1 }];
const modes = ['ts-main', 'ts-transfer', 'wasm-main', 'wasm-worker', 'wasm-pool', 'simd-pool', 'rayon'];
const app = path.join(root, 'research/v05'), shell = path.join(root, 'artifacts/v05');
const publicDir = path.join(shell, 'wasm'), outDir = path.join(shell, 'dist');
const artifacts = path.join(shell, 'measure');
mkdirSync(artifacts, { recursive: true });
const output = mkdtempSync(path.join(artifacts, 'run-'));
const sha = value => createHash('sha256').update(value).digest('hex');
const record = value => appendFileSync(path.join(output, 'trace.ndjson'), JSON.stringify(value) + '\n');
const hashFiles = (folder, files) => Object.fromEntries(files.map(file => {
  const contents = readFileSync(path.join(folder, file));
  return [file, { sha256: sha(contents), bytes: contents.length, gzipBytes: gzipSync(contents).length }];
}));
const sourceFiles = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
  'research/v05', 'packages', 'examples', 'scripts/lib.mjs', 'package.json', 'package-lock.json'], { cwd: root, encoding: 'utf8' })
  .split('\0').filter(Boolean).sort();
const gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const sourceHash = sha(sourceFiles.map(file => `${file}\0${sha(readFileSync(path.join(root, file)))}\n`).join(''));
const relativeFiles = dir => walk(dir).map(file => path.relative(dir, file).split(path.sep).join('/'));
const binaries = hashFiles(publicDir, relativeFiles(publicDir));
await build({ root: app, configFile: false, publicDir, logLevel: 'error', build: { outDir, emptyOutDir: true } });
const assets = hashFiles(outDir, relativeFiles(outDir));
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const server = await preview({ root: app, configFile: false, publicDir, build: { outDir }, logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0, headers } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const sort = numbers => [...numbers].sort((a, b) => a - b);
const percentile = (numbers, p) => sort(numbers)[Math.ceil(numbers.length * p) - 1];
const distribution = numbers => ({ n: numbers.length, p50: percentile(numbers, .5), p95: percentile(numbers, .95) });
const evidence = new Map(), golden = new Map(), rows = [];

function assertEqual(key, value) {
  if (evidence.has(key)) assert.deepEqual(value, evidence.get(key), key);
  else evidence.set(key, value);
}

function threads(mask) {
  let count = 0;
  for (let bits = mask; bits; bits &= bits - 1) count++;
  return count;
}

async function trial(browser, profile, mode, block) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('requestfailed', request => errors.push(`${request.url()} ${request.failure().errorText}`));
    await page.goto(origin);
    await page.waitForFunction(() => window.v05 !== undefined);
    const seed = 417 + (block - 1) * 31;
    const key = `${block}:${profile.id}`;
    const startup = await page.evaluate(({ profile, mode, seed }) => window.v05.open(profile, mode, seed), { profile, mode, seed });
    assert.ok(startup.crossOriginIsolated, 'Cross-origin isolation required for matched contexts');
    let cold, growth;
    const warm = [];
    for (let index = 0; index <= warmup + repeats; index++) {
      const audit = block === 1 && (index === 0 || index === warmup + repeats);
      const sample = await page.evaluate(({ index, audit }) => window.v05.step(index, audit), { index, audit });
      assert.equal(sample.chunks, profile.count);
      assert.ok(sample.quads > 0 && sample.visible > 0);
      assertEqual(`${key}:${index}`, { hashes: sample.hashes, quads: sample.quads, bytes: sample.bytes, surface: sample.surface });
      if (mode.startsWith('ts')) assert.ok(sample.work.every(work => work.kernelMs === undefined));
      else assert.ok(sample.work.every(work => work.snapshotBytes > 0 && work.copyInBytes > 0 && threads(work.threads) > 0));
      const phase = index === 0 ? 'cold' : index <= warmup ? 'warmup' : 'warm';
      record({ operation: 'step', block, profile: profile.id, mode, phase, ...sample });
      if (phase === 'cold') cold = sample;
      if (phase === 'warm') warm.push(sample);
    }
    if (block === 1) {
      const png = await page.locator('#terrain').screenshot();
      const hash = sha(png);
      if (golden.has(profile.id)) assert.equal(hash, golden.get(profile.id), `${profile.id}: rendered pixels differ`);
      else {
        golden.set(profile.id, hash);
        writeFileSync(path.join(output, `golden-${profile.id}.png`), png);
      }
      if (!mode.startsWith('ts')) {
        growth = await page.evaluate(() => window.v05.growth());
        assert.ok(growth.after > growth.before && growth.rectangles === 6);
      }
    }
    await page.evaluate(() => window.v05.close());
    assert.deepEqual(errors, [], `${profile.id} ${mode}`);
    record({ operation: 'session', block, profile: profile.id, mode, startup, growth });
    return { block, profile: profile.id, mode, startup, cold, warm, growth };
  } finally { await context.close(); }
}

function compact(rows) {
  const cold = rows.map(row => row.cold);
  const warm = rows.flatMap(row => row.warm);
  const fields = Object.keys(warm[0].times).map(key => [key, distribution(warm.map(sample => sample.times[key]))]);
  const workKeys = Object.keys(warm[0].work[0]).filter(key => key !== 'threads');
  const work = Object.fromEntries(workKeys.map(key => [key, distribution(warm.map(sample =>
    sample.work.reduce((total, task) => total + task[key], 0)))]));
  const base = {
    coldFirstFrameMs: distribution(rows.map(row => row.startup.openMs + row.cold.times.endToEndMs)),
    coldOpenMs: distribution(rows.map(row => row.startup.openMs)),
    coldFrameAfterOpenMs: distribution(cold.map(sample => sample.times.endToEndMs)),
    ...Object.fromEntries(fields), work, residentWasmBytes: distribution(warm.map(sample => sample.residentWasmBytes)),
    threadCount: distribution(warm.map(sample => Math.max(...sample.work.map(task => threads(task.threads ?? 0))))),
    inputTransferBytes: distribution(warm.map(sample => sample.inputTransferBytes)),
    outputTransferBytes: distribution(warm.map(sample => sample.outputTransferBytes)),
  };
  return base;
}

let browser;
try {
  const args = values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  browser = await chromium.launch({ channel: values.channel, headless: true, args });
  const cdp = await browser.newBrowserCDPSession();
  const { gpu } = await cdp.send('SystemInfo.getInfo');
  await cdp.detach();
  for (let block = 1; block <= blocks; block++) {
    for (const profile of profiles) {
      const active = modes.filter(mode => mode !== 'rayon' || profile.side === 64);
      const rotate = (block - 1) % active.length;
      const order = [...active.slice(rotate), ...active.slice(0, rotate)];
      for (const mode of order) rows.push(await trial(browser, profile, mode, block));
      console.log(`V05 ${profile.id} block ${block}/${blocks}: oracle passed for ${active.length} modes`);
    }
  }
  const stats = {}, comparison = {};
  for (const profile of profiles) {
    const candidates = Object.groupBy(rows.filter(row => row.profile === profile.id), row => row.mode);
    stats[profile.id] = Object.fromEntries(Object.entries(candidates).map(([mode, runs]) => [mode, compact(runs)]));
    comparison[profile.id] = {};
    for (const [mode, runs] of Object.entries(candidates)) {
      const baselines = new Set(['ts-main', 'ts-transfer',
        ...(mode === 'simd-pool' || mode === 'rayon' ? ['wasm-pool'] : []),
        ...(mode === 'rayon' ? ['wasm-worker'] : [])]);
      comparison[profile.id][mode] = Object.fromEntries([...baselines].filter(baseline => baseline !== mode)
        .map(baseline => {
          const paired = runs.map((row, i) => percentile(candidates[baseline][i].warm.map(step => step.times.endToEndMs), .5) /
            percentile(row.warm.map(step => step.times.endToEndMs), .5));
          const speedup = percentile(paired, .5), wins = paired.filter(ratio => ratio > 1).length;
          return [baseline, { runs: paired, speedup, wins, passed: blocks === 7 && wins >= 6 && speedup >= 1.10 }];
        }));
    }
  }
  const summary = {
    version: 1, recordedAt: new Date().toISOString(), gitCommit, sourceHash, settings: { blocks, warmup, repeats, viewport, profiles },
    environment: { node: process.version, os: os.version(), cpu: os.cpus()[0].model, browser: browser.version(),
      channel: values.channel ?? 'playwright', args, glRenderer: gpu.auxAttributes?.glRenderer },
    build: { binaries, assets, versions: readFileSync(path.join(publicDir, 'versions.txt'), 'utf8') },
    stats, comparison, golden: Object.fromEntries(golden),
  };
  writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`V05 evidence: ${output}`);
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
