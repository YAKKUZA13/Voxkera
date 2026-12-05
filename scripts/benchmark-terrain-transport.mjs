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
  smoke: { type: 'boolean' }, workers: { type: 'string' }, channel: { type: 'string' }, output: { type: 'string' },
} });
const workers = Number(values.workers ?? 4);
assert.ok(workers === 2 || workers === 4, 'Use --workers=2 or --workers=4');
const smoke = Boolean(values.smoke);
const settings = { workers, smoke, blocks: smoke ? 1 : 7, repeats: smoke ? 2 : 12,
  gate: { transportShareOfService: 0.1, minBlocks: 6, practicalWallSpeedup: 1.10 } };
const artifacts = path.resolve(root, values.output ?? 'artifacts/optimization/terrain-transport');
mkdirSync(artifacts, { recursive: true });
const run = mkdtempSync(path.join(artifacts, 'run-'));
const trace = path.join(run, 'trace.ndjson');
const app = path.join(root, 'examples', 'terrain');
const outDir = path.join(run, 'dist');
const entry = 'transport-benchmark.html';
const hash = data => createHash('sha256').update(data).digest('hex');
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const commitAtRun = git(['rev-parse', 'HEAD']).trim();
const paths = ['packages', 'examples/terrain', 'scripts/benchmark-terrain-transport.mjs', 'package-lock.json'];
const inputs = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...paths]).split('\0').filter(Boolean).sort();
const sourceHash = hash(inputs.map(file => `${file}\0${hash(readFileSync(path.join(root, file)))}\n`).join(''));
const sourceDirty = Boolean(git(['status', '--porcelain', '--untracked-files=all', '--', ...paths]).trim());

await build({ root: app, configFile: false, logLevel: 'error', build: { outDir, emptyOutDir: false,
  rollupOptions: { input: path.join(app, entry) } } });
const files = Object.fromEntries(walk(outDir).map(file => [path.relative(outDir, file).replaceAll(path.sep, '/'), hash(readFileSync(file))]));
const server = await preview({ root: app, configFile: false, logLevel: 'silent', build: { outDir }, preview: {
  host: '127.0.0.1', port: 0, strictPort: true, headers: {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
  },
} });

const modes = ['transfer', 'clone', 'sab'];
const blocks = [];
const caseName = ({ fixture, side, count }) => `${fixture}-${side}-${count}`;
function stats(values) {
  assert.ok(values.length && values.every(Number.isFinite));
  const sorted = values.toSorted((left, right) => left - right);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { n: sorted.length, p50: at(.5), p95: at(.95), p99: at(.99), max: sorted.at(-1) };
}
function transportStages({ transport, materializeMs }) {
  const inboundMs = transport.startedAt - transport.dispatchAt;
  const snapshotMs = transport.inputReadyAt - transport.startedAt;
  const outboundMs = transport.receivedAt - transport.outputReadyAt;
  const transportMs = inboundMs + snapshotMs + outboundMs;
  const serviceMs = transport.receivedAt - transport.dispatchAt + materializeMs;
  return { inboundMs, snapshotMs, outboundMs, transportMs, serviceMs,
    transportShare: Math.max(0, transportMs) / serviceMs };
}

function describe(batches) {
  const work = batches.flatMap(batch => batch.jobs.map(job => ({ ...job, ...transportStages(job) })));
  return { wallMs: stats(batches.map(batch => batch.wallMs)), ...Object.fromEntries([
    'queueMs', 'haloMs', 'inboundMs', 'snapshotMs', 'outboundMs', 'transportMs', 'transportShare',
    'serviceMs', 'materializeMs', 'inputBytes', 'outputBytes', 'receiverCopiedBytes', 'pendingJobs',
  ].map(field => [field, stats(work.map(job => job[field]))])), meshMs: stats(work.map(job => job.work.meshMs)) };
}

function summarize() {
  const cases = blocks[0].modes.transfer.cases.map(caseName);
  const find = (block, mode, name) => block.modes[mode].cases.find(item => caseName(item) === name).batches;
  return Object.fromEntries(cases.map(name => {
    const observations = Object.fromEntries(modes.map(mode => [mode, describe(blocks.flatMap(block => find(block, mode, name)))]));
    const perBlock = blocks.map(block => Object.fromEntries(modes.map(mode => [mode, describe(find(block, mode, name))])));
    const paired = Object.fromEntries(modes.slice(1).map(mode => {
      const ratios = perBlock.map(row => row.transfer.wallMs.p50 / row[mode].wallMs.p50);
      const speedup = stats(ratios);
      const faster = ratios.filter(ratio => ratio > 1).length;
      return [mode, { ratios, speedup, faster, clearsThreshold: speedup.p50 >= settings.gate.practicalWallSpeedup &&
        faster >= settings.gate.minBlocks }];
    }));
    const transportBlocks = perBlock.map(row => row.transfer.transportShare.p50);
    const aboveThreshold = transportBlocks.filter(share => share >= settings.gate.transportShareOfService).length;
    return [name, { observations, perBlock, paired, gate: { transportBlocks, aboveThreshold,
      confirmed: aboveThreshold >= settings.gate.minBlocks } }];
  }));
}

let browser;
try {
  browser = await chromium.launch({ channel: values.channel ?? 'msedge', headless: true });
  const environment = { browser: browser.version(), channel: values.channel ?? 'msedge', cpu: os.cpus()[0].model.trim(),
    logicalCores: os.cpus().length, os: os.version(), node: process.version, isolated: true };
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  for (let index = 0; index < settings.blocks; index++) {
    const shift = index % modes.length;
    const rotated = [...modes.slice(shift), ...modes.slice(0, shift)];
    const order = Math.floor(index / modes.length) % 2 ? rotated.toReversed() : rotated;
    const results = {};
    for (const mode of order) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${origin}/${entry}`);
        const result = await page.evaluate(({ mode, workers, repeats, smoke, controls }) =>
          window.measureTerrainTransport(mode, workers, repeats, smoke, controls), { mode, workers, repeats: settings.repeats, smoke, controls: index === 0 });
        assert.deepEqual(errors, []);
        for (const sample of result.cases) {
          const previous = Object.values(results)[0]?.cases.find(item => caseName(item) === caseName(sample));
          if (previous) assert.deepEqual(sample.hashes, previous.hashes, caseName(sample));
        }
        assert.ok(result.windowStats.peakJobs <= workers && result.windowStats.peakInputBytes <= result.limits.inputBytes &&
          result.windowStats.peakReservedOutputBytes <= result.limits.outputBytes);
        results[mode] = result;
        appendFileSync(trace, JSON.stringify({ block: index + 1, mode, ...result }) + '\n');
      } finally { await context.close(); }
    }
    blocks.push({ order, modes: results });
    console.log(`Terrain transport block ${index + 1}/${settings.blocks} passed`);
  }
  const summary = { schemaVersion: 1, recordedAt: new Date().toISOString(), commitAtRun, sourceHash, sourceDirty, files,
    settings, environment, order: blocks.map(block => block.order), lifecycle: Object.fromEntries(modes.map(mode => [mode, blocks[0].modes[mode].lifecycle])),
    cases: summarize() };
  writeFileSync(path.join(run, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(`Terrain transport replay passed. Evidence: ${run}`);
} catch (error) {
  console.error(`Partial terrain transport evidence: ${run}`);
  throw error;
} finally {
  try { await browser?.close(); }
  finally { await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve())); }
}
