import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = process.argv[2] ?? join(root, 'artifacts', 'renderer-probe.json');
const seconds = Number(process.argv[3] ?? 300);
if (process.platform !== 'win32' || !Number.isInteger(seconds) || seconds < 30) {
  throw new Error('Expected Windows and a duration of at least 30 seconds.');
}
const hash = data => createHash('sha256').update(data).digest('hex');
const build = JSON.parse(await readFile(join(root, 'dist', 'build.json'), 'utf8')).builds.stock;
const files = new Map(await Promise.all(Object.keys(build).map(async file => [
  file, await readFile(join(root, 'dist', 'stock', file)),
])));
for (const [file, data] of files) {
  if (hash(data) !== build[file].sha256 || data.length !== build[file].bytes) throw new Error(`Build hash mismatch: ${file}`);
}

const runtimePath = 'runtime/runtime.js';
const stock = files.get(runtimePath).toString('utf8');
const cacheGuard = 'if (addrStr.size >= 1 << 14) {';
if (stock.split(cacheGuard).length !== 2) throw new Error('Unexpected string cache implementation');
const counter = '\nexport function h07CacheSizes() { return { id: ME, addresses: addrStr.size, strings: strAddr.size }; }\n';
const variants = {
  idle: stock + counter,
  stock: stock + counter,
  'in-page': stock + counter,
  bounded: stock.replace(cacheGuard, 'if (addrStr.size >= 1 << 14 || strAddr.size >= 1 << 14) {') + counter,
};
const workPath = 'src/work.js';
const driverPath = 'src/driver.js';
function appendField(path, before, after) {
  const script = files.get(path).toString('utf8');
  if (script.split(before).length !== 2) throw new Error(`Unexpected compiled workload: ${path}`);
  const declaration = "import { h07CacheSizes } from '../runtime/runtime.js';\n";
  files.set(path, (path === workPath ? declaration : '') + script.replace(before, after));
}
appendField(workPath, 'return { entries, payloadBytes, kernelMs:', 'return { cache: h07CacheSizes(), entries, payloadBytes, kernelMs:');
appendField(driverPath, 'entries: a.entries + b.entries,', 'caches: [a.cache, b.cache], entries: a.entries + b.entries,');
const server = createServer((request, response) => {
  const [, mode, ...parts] = new URL(request.url, 'http://127.0.0.1').pathname.split('/');
  const file = parts.join('/');
  const headers = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cache-Control': 'no-store',
  };
  if (mode === 'favicon.ico') return response.writeHead(204, headers).end();
  if (!Object.hasOwn(variants, mode) || !files.has(file)) return response.writeHead(404, headers).end();
  response.writeHead(200, {
    ...headers, 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(file === runtimePath ? variants[mode] : files.get(file));
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

async function profile(mode) {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage();
    const pageCdp = await page.context().newCDPSession(page);
    const browserCdp = await browser.newBrowserCDPSession();
    const url = `http://127.0.0.1:${server.address().port}/${mode}`;
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const response = await page.goto(`${url}/index.html`);
    if (!response?.ok()) throw new Error(`${mode}: page load failed`);
    const call = (method, ...args) => page.evaluate(({ method, args }) => globalThis.h07[method](...args), { method, args });
    await call('open', false);
    const samples = [];
    const workerCaches = new Map();
    let round = 0;
    let entries = 0;
    const start = performance.now();

    async function sample() {
      const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
      const probe = spawnSync('python', [join(root, '../h01/consumer/chrome_memory.py')], {
        input: JSON.stringify(processInfo.map(({ id }) => id)) + '\n',
        encoding: 'utf8', windowsHide: true, timeout: 5000,
      });
      if (probe.status !== 0 || !probe.stdout) throw new Error(`${mode}: process memory probe failed`);
      const types = Object.fromEntries(processInfo.map(({ id, type }) => [id, type]));
      const renderers = JSON.parse(probe.stdout)
        .filter(row => types[row.pid] === 'renderer');
      if (!renderers.length || !renderers.every(row => Number.isInteger(row.privateBytes))) {
        throw new Error(`${mode}: renderer memory unavailable`);
      }
      const workers = [...workerCaches.values()].sort((a, b) => a.id - b.id);
      const pageCache = await page.evaluate(async url => (await import(url)).h07CacheSizes(), `${url}/${runtimePath}`);
      const v8 = await pageCdp.send('Runtime.getHeapUsage');
      const { stats } = await call('snapshot', round);
      if (errors.length) throw new Error(errors.join('\n'));
      samples.push({
        elapsedMs: performance.now() - start, round, entries, workers, workerCount: page.workers().length, pageCache, v8, renderers, stats,
      });
    }

    await sample();
    for (let second = 0; second < seconds; second += 15) {
      const until = start + 1000 * Math.min(second + 15, seconds);
      const remaining = until - performance.now();
      if (mode === 'in-page') {
        const window = await page.evaluate(async ({ firstRound, remaining }) => {
          const until = performance.now() + remaining;
          const caches = new Map();
          let round = firstRound;
          let entries = 0;
          while (performance.now() < until) {
            const pulseStart = performance.now();
            const count = [64, 128, 256][round % 3];
            const pulse = await globalThis.h07.pulse(++round, count);
            entries += pulse.entries;
            for (const cache of pulse.caches) caches.set(cache.id, cache);
            const pause = Math.min(pulseStart + 200, until) - performance.now();
            if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause));
          }
          return { round, entries, caches: [...caches.values()] };
        }, { firstRound: round, remaining });
        round = window.round;
        entries += window.entries;
        for (const cache of window.caches) workerCaches.set(cache.id, cache);
        const pause = until - performance.now();
        if (pause > 0) await delay(pause);
      } else if (mode === 'idle') {
        if (remaining > 0) await delay(remaining);
      } else {
        while (performance.now() < until) {
          const pulseStart = performance.now();
          const count = [64, 128, 256][round % 3];
          const pulse = await call('pulse', ++round, count);
          entries += pulse.entries;
          for (const cache of pulse.caches) workerCaches.set(cache.id, cache);
          const pause = Math.min(pulseStart + 200, until) - performance.now();
          if (pause > 0) await delay(pause);
        }
      }
      await sample();
    }
    const cleanup = await call('cleanup');
    await call('stop');
    return {
      mode, browser: browser.version(), samples, cleanup,
      runtimeSha256: hash(variants[mode]),
    };
  } finally {
    await browser.close();
  }
}

try {
  const outcomes = await Promise.allSettled(Object.keys(variants).map(profile));
  const profiles = outcomes.map(outcome => {
    if (outcome.status === 'rejected') throw outcome.reason;
    return outcome.value;
  });
  const sourceSha256 = hash(await readFile(fileURLToPath(import.meta.url)));
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify({
    seconds, pulseMs: 200, timestamp: new Date().toISOString(), sourceSha256,
    stockRuntimeSha256: hash(stock),
    workloadSha256: { [workPath]: hash(files.get(workPath)), [driverPath]: hash(files.get(driverPath)) },
    profiles,
  }, null, 2) + '\n');
} finally {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
