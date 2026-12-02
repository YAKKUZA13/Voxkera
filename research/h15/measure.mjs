import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, freemem, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { v8Probe, watched, winProbe } from './probes.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const pilot = args.includes('--pilot');
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : pilot ? 'pilot' : 'h15');
const seconds = Number(option('seconds', smoke ? 6 : pilot ? 45 : 3600));
const channel = option('browser', 'msedge');
const variants = ['stock', 'telemetry', 'native', 'idle', 'dispatch-only', 'bounded-notes'];
const modes = option('profiles', smoke || pilot ? variants.join(',') : 'stock,native').split(',');
assert.ok(/^[a-z0-9-]+$/u.test(tag) && Number.isInteger(seconds) && seconds >= 1);
assert.ok(modes.length && new Set(modes).size === modes.length && modes.every(mode => variants.includes(mode)));
const pulseMs = 200;
const freeMemoryWarning = 1536 * 2 ** 20;
const freeMemoryLimit = 768 * 2 ** 20;
let warnedAboutMemory = false;
const sampleMs = smoke ? 2000 : pilot ? 5000 : 15000;
const duration = seconds * 1000;
const rounds = duration / pulseMs;
const checkpoints = [...new Set([60, 600, 3600, seconds].filter(value => value <= seconds))];
const batchSizes = [64, 128, 256];
const weights = [32, 512, 8192];
const memoryScript = '../h01/consumer/chrome_memory.py';
const destination = join(root, 'artifacts', tag);
const digest = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(root, 'dist/build.json'));
const build = JSON.parse(buildBytes);
const files = new Map(await Promise.all(Object.entries(build.files).map(async ([name, info]) => {
  const data = await readFile(join(root, 'dist', name));
  assert.equal(digest(data), info.sha256, name);
  return [name, data];
})));
const replacements = new Map(await Promise.all(Object.entries(build.variants).map(async ([mode, info]) => {
  const data = await readFile(join(root, 'dist/variants', `${mode}.js`));
  assert.equal(digest(data), info.sha256, mode);
  return [mode, { name: info.file, data }];
})));
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(destination);
await writeFile(join(destination, 'build.json'), buildBytes);
const record = row => appendFile(join(destination, 'trials.ndjson'), JSON.stringify(row) + '\n');
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store',
};
const server = createServer((request, response) => {
  const [, mode, ...bits] = new URL(request.url, 'http://127.0.0.1').pathname.split('/');
  const name = bits.join('/');
  if (mode === 'favicon.ico') return response.writeHead(204, headers).end();
  if (!modes.includes(mode) || !files.has(name)) return response.writeHead(404, headers).end();
  const replacement = replacements.get(mode);
  return response.writeHead(200, {
    ...headers, 'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(replacement?.name === name ? replacement.data : files.get(name));
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const windows = winProbe(join(root, memoryScript));
const origin = `http://127.0.0.1:${server.address().port}`;
const opened = [];
const at = moment => delay(Math.max(0, moment - performance.now()));

async function open(mode) {
  const browser = await chromium.launch({ channel, headless: true });
  const profile = { mode, browser, closed: false, round: 0, entries: 0, payloadBytes: 0, batches: [] };
  opened.push(profile);
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const system = await browser.newBrowserCDPSession();
  const heap = await v8Probe(cdp);
  const failures = [];
  const workers = new Map();
  let nextWorker = 0;
  page.on('worker', worker => {
    workers.set(worker, { number: ++nextWorker, url: worker.url() });
    worker.once('close', () => workers.delete(worker));
  });
  page.on('pageerror', failure => failures.push(String(failure)));
  page.on('console', message => { if (message.type() === 'error') failures.push(message.text()); });
  const response = await page.goto(`${origin}/${mode}/index.html`);
  assert.ok(response?.ok(), mode);
  assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
  assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
  await page.waitForFunction(() => !!globalThis.h15);
  const call = (method, ...args) => watched(page.evaluate(({ method, args }) => globalThis.h15[method](...args),
    { method, args }), `${mode}.${method}`);
  const readyMs = await call('open');
  Object.assign(profile, { context, page, system, heap, cdp, call, failures, workers, readyMs });
  return profile;
}

function expected(round, count) {
  let entries = count;
  let payloadBytes = 0;
  for (let index = 0; index < count; index++) {
    payloadBytes += 8 * weights[(round + index) % weights.length];
    if (index < 2 || (index & 15) === 0) {
      entries++;
      payloadBytes += 256;
    }
  }
  return { entries: 2 * entries, payloadBytes: 2 * payloadBytes };
}

async function pulse(profile, round, count, deadline) {
  const began = performance.now();
  const reply = await profile.call('pulse', round, count);
  assert.deepEqual({ entries: reply.entries, payloadBytes: reply.payloadBytes }, expected(round, count));
  profile.round++;
  profile.entries += reply.entries;
  profile.payloadBytes += reply.payloadBytes;
  profile.batches.push([round, began - deadline, performance.now() - began, reply.kernelMs, reply.roundTripMs]);
}

function rootCount(round) {
  return 2 * (Math.min(round, 8) + Math.min(round, 48));
}

async function checkSystemMemory(freeSystemBytes, elapsedMs) {
  if (freeSystemBytes < freeMemoryLimit) {
    await record({ phase: 'aborted', reason: 'available physical memory', elapsedMs, freeSystemBytes });
    throw new Error('H15 available physical memory fell below 768 MiB.');
  }
  if (!warnedAboutMemory && freeSystemBytes < freeMemoryWarning) {
    warnedAboutMemory = true;
    console.warn('H15 available physical memory fell below 1.5 GiB.');
  }
}

async function capture(profiles, phase, nominalMs, start, roots) {
  const elapsedMs = performance.now() - start;
  const samples = await Promise.all(profiles.map(async profile => {
    const handle = await profile.system.send('SystemInfo.getProcessInfo');
    const warmRound = roots === 'live' && !['idle', 'dispatch-only'].includes(profile.mode) ? profile.round :
      roots === 'fresh' ? 1 : 0;
    const [diagnostics, v8] = profile.closed ? [null, null] : await Promise.all([
      profile.call('snapshot', warmRound), profile.heap.read(),
    ]);
    if (diagnostics) assert.equal(diagnostics.checkedRoots, rootCount(warmRound), profile.mode);
    assert.deepEqual(profile.failures, []);
    return {
      mode: profile.mode, round: profile.round, entries: profile.entries, payloadBytes: profile.payloadBytes,
      batches: profile.batches.splice(0), diagnostics, v8, activeWorkers: [...profile.workers.values()],
      processInfo: handle.processInfo,
    };
  }));
  const ids = [...new Set(samples.flatMap(row => row.processInfo.map(({ id }) => id)))];
  const counters = await windows.read(ids);
  const freeSystemBytes = freemem();
  for (const sample of samples) {
    const processes = sample.processInfo.map(({ id, type, cpuTime }) => ({ ...counters.get(id), pid: id, type, cpuTime }));
    const { processInfo, ...payload } = sample;
    await record({ phase, nominalMs, elapsedMs, captureMs: performance.now() - start - elapsedMs,
      freeSystemBytes, ...payload, processes });
  }
  await checkSystemMemory(freeSystemBytes, elapsedMs);
}

try {
  const profiles = [];
  for (const mode of modes) profiles.push(await open(mode));
  const sources = ['build.mjs', 'measure.mjs', 'probes.mjs', 'package.json', 'package-lock.json', memoryScript,
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`)];
  const sourceSha256 = Object.fromEntries(await Promise.all(sources.sort().map(async name =>
    [name, digest(await readFile(join(root, name)))])));
  const env = {
    experiment: 'H15', timestamp: new Date().toISOString(), node: process.version, os: `${process.platform} ${release()} ${process.arch}`,
    cpu: cpus()[0]?.model.trim(), logicalCpus: cpus().length, memoryBytes: totalmem(), freeMemoryAtStart: freemem(),
    browser: { channel, version: profiles[0].browser.version(), headless: true },
    modes, pulseMs, seconds, sampleMs, checkpoints, rounds, batchSizes,
    pilot, smoke, freeMemoryWarning, freeMemoryLimit, sourceSha256, buildSha256: digest(buildBytes),
    processInfoAtOpen: Object.fromEntries(await Promise.all(profiles.map(async p => [
      p.mode, (await p.system.send('SystemInfo.getProcessInfo')).processInfo,
    ]))),
    poolReadyMs: Object.fromEntries(profiles.map(p => [p.mode, p.readyMs])),
  };
  await writeFile(join(destination, 'environment.json'), JSON.stringify(env, null, 2) + '\n');
  await capture(profiles, 'baseline', 0, performance.now(), 'empty');
  const start = performance.now();
  for (let round = 1; round <= rounds; round++) {
    const due = start + (round - 1) * pulseMs;
    await at(due);
    const count = batchSizes[(round - 1) % batchSizes.length];
    await Promise.all(profiles.filter(p => p.mode !== 'idle').map(
      p => pulse(p, round, p.mode === 'dispatch-only' ? 0 : count, due),
    ));
    const elapsed = round * pulseMs;
    if (elapsed % sampleMs === 0 || elapsed === duration || checkpoints.includes(elapsed / 1000)) {
      await at(start + elapsed);
      await capture(profiles, 'sample', elapsed, start, 'live');
      if (checkpoints.includes(elapsed / 1000)) {
        console.log(`H15 ${elapsed / 1000} s: ${profiles.map(p => `${p.mode} ${p.entries} entries`).join(', ')}`);
      }
    }
  }
  if (!pilot && !smoke || args.includes('--lifecycle')) {
    const settle = smoke ? 1000 : 8000;
    await delay(settle);
    await capture(profiles, 'quiet', null, start, 'live');
    const cleared = await Promise.all(profiles.map(p => p.call('cleanup')));
    await delay(settle);
    await capture(profiles, 'roots-cleared', null, start, 'empty');
    await Promise.all(profiles.map(p => p.call('stop')));
    await delay(settle);
    await capture(profiles, 'pool-stopped', null, start, 'empty');
    const restarted = await Promise.all(profiles.map(async p => {
      const readyMs = await p.call('open');
      const result = await p.call('pulse', 1, 64);
      assert.deepEqual({ entries: result.entries, payloadBytes: result.payloadBytes }, expected(1, 64));
      return { mode: p.mode, readyMs, result };
    }));
    await delay(settle);
    await capture(profiles, 'pool-restarted', null, start, 'fresh');
    await Promise.all(profiles.map(async p => {
      await p.context.close();
      p.closed = true;
    }));
    await delay(settle);
    await capture(profiles, 'context-closed', null, start, 'empty');
    await record({ phase: 'lifecycles', cleared, restarted });
  }
  await record({ phase: 'complete', elapsedMs: performance.now() - start,
    profiles: profiles.map(({ mode, round, entries, payloadBytes }) => ({ mode, round, entries, payloadBytes })) });
} finally {
  await Promise.allSettled(opened.map(profile => profile.browser.close()));
  windows.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
