import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h07');
const channel = option('browser', 'msedge');
const seconds = Number(option('seconds', smoke ? '12' : '3600'));
if (!/^[a-z0-9-]+$/u.test(tag) || !Number.isInteger(seconds) || seconds < 1) throw new Error('Invalid run options');
const durationMs = seconds * 1000;
const destination = join(root, 'artifacts', tag);
const pulseMs = 200;
const sampleMs = smoke ? 1000 : 5000;
const sweepMs = smoke ? 2500 : 5000;
const watchdogMs = 25000;
const pulseCounts = [64, 128, 256];
const checkpoints = [...new Set([60, 600, 3600, seconds].filter(value => value <= seconds))];
const profiles = [
  { name: 'acyclic', build: 'telemetry', cyclic: false, periodic: false, seconds },
  { name: 'cycles', build: 'telemetry', cyclic: true, periodic: true, seconds },
  { name: 'cycles-off', build: 'telemetry', cyclic: true, periodic: false, seconds: Math.min(seconds, 60) },
  { name: 'stock-control', build: 'stock', cyclic: false, periodic: false, seconds: Math.min(seconds, 60) },
];
const growthLimit = { bytes: 128 * 1024, fraction: 0.05, slopeBytesPerMinute: 8192 };
const memoryHelper = '../h01/consumer/chrome_memory.py';
const hash = data => createHash('sha256').update(data).digest('hex');
const manifestBytes = await readFile(join(root, 'dist', 'build.json'));
const { builds } = JSON.parse(manifestBytes);
for (const [mode, files] of Object.entries(builds)) {
  for (const [file, { sha256 }] of Object.entries(files)) {
    if (hash(await readFile(join(root, 'dist', mode, file))) !== sha256) throw new Error(`Build file changed: ${mode}/${file}`);
  }
}
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(destination);
let writes = Promise.resolve();
function record(row) {
  writes = writes.then(() => appendFile(join(destination, 'trials.ndjson'), JSON.stringify(row) + '\n'));
  return writes;
}

async function watched(promise, message, ms = watchdogMs) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Watchdog: ${message}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cache-Control': 'no-store',
};
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
  if (pathname === 'favicon.ico') {
    res.writeHead(204, headers).end();
    return;
  }
  const split = pathname.indexOf('/');
  const mode = pathname.slice(0, split);
  const file = pathname.slice(split + 1);
  if (!Object.hasOwn(builds, mode) || !Object.hasOwn(builds[mode], file)) {
    res.writeHead(404, headers).end();
    return;
  }
  try {
    const data = await readFile(join(root, 'dist', mode, file));
    res.writeHead(200, {
      ...headers, 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
    }).end(data);
  } catch {
    res.writeHead(404, headers).end();
  }
});
await new Promise((done, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', done);
});

function command(file, args) {
  try {
    return execFileSync(file, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

async function environment(browser, session) {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const source = [
    'index.html', 'package.json', 'package-lock.json', 'build.mjs', 'measure.mjs', 'telemetry.mjs', 'tsconfig.json', memoryHelper,
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`),
  ];
  const sourceSha256 = Object.fromEntries(await Promise.all(source.sort().map(async file => [
    file, hash(await readFile(join(root, file))),
  ])));
  const system32 = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
  const processor = platform() === 'win32' ? command(
    join(system32, 'WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-Command', 'Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors | ConvertTo-Json -Compress'],
  ) : null;
  const power = platform() === 'win32' ? command(join(system32, 'powercfg.exe'), ['/getactivescheme']) : null;
  const gpu = (await session.send('SystemInfo.getInfo')).gpu.devices.map(({ deviceString }) => deviceString);
  return {
    experiment: 'H07', git: command('git', ['rev-parse', 'HEAD']), sourceSha256, buildSha256: hash(manifestBytes),
    packages: Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(name => {
      const { version, integrity } = lock.packages[`node_modules/${name}`];
      return [name, { version, integrity }];
    })),
    timestamp: new Date().toISOString(), node: process.version, os: `${platform()} ${release()} ${process.arch}`,
    browser: { channel, version: browser.version(), headless: true, gpu },
    cpu: cpus()[0]?.model.trim(), processor: processor ? JSON.parse(processor) : null,
    logicalCpus: cpus().length, memoryBytes: totalmem(),
    powerPlanGuid: power?.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu)?.[0] ?? null,
    smoke, seconds, profiles, checkpoints, pulseMs, pulseCounts, sampleMs, sweepMs, watchdogMs, growthLimit,
  };
}

async function makePage(browser, build, cyclic) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/${build}/index.html`);
    if (!response?.ok() || response.headers()['cross-origin-opener-policy'] !== 'same-origin' ||
        response.headers()['cross-origin-embedder-policy'] !== 'require-corp') throw new Error('Missing isolation headers');
    const call = (method, ...args) => watched(
      page.evaluate(input => globalThis.h07[input.method](...input.args), { method, args }), `${build}.${method}`,
    );
    const readyMs = await call('open', cyclic);
    return { context, page, call, errors, readyMs };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function gates(browser, build) {
  for (const gate of ['lifetime-cycles', 'exhaustion']) {
    const test = await makePage(browser, build, true);
    try {
      const result = await test.call(gate === 'exhaustion' ? 'exhaustion' : 'gates');
      const cleanup = await test.call('cleanup');
      if (cleanup.collection.blocks !== 3 || test.errors.length) throw new Error('Gate cleanup or browser exception');
      await record({ phase: 'gate', gate, build, result, cleanup, status: 'pass' });
      await test.call('stop');
      console.log(`H07 ${build} ${gate} PASS`);
    } finally {
      await test.context.close();
    }
  }
}

function memoryReader(session) {
  if (platform() !== 'win32') return { close() {}, sample: async () => ({ status: 'unsupported' }) };
  const child = spawn('python', [join(root, memoryHelper)], {
    cwd: root, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  let failure;
  child.on('error', error => { failure = String(error); });
  child.stdin.on('error', error => { failure = String(error); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    close() { child.stdin.end(); },
    async sample() {
      if (failure) return { status: 'error', error: failure };
      try {
        const { processInfo } = await session.send('SystemInfo.getProcessInfo');
        const types = Object.fromEntries(processInfo.map(({ id, type }) => [id, type]));
        child.stdin.write(JSON.stringify(processInfo.map(({ id }) => id)) + '\n');
        const result = await watched(lines.next(), 'Windows process memory', 5000);
        if (result.done) throw new Error('Memory probe exited');
        return { status: 'pass', processes: JSON.parse(result.value).map(row => ({ ...row, type: types[row.pid] })) };
      } catch (error) {
        failure = String(error);
        return { status: 'error', error: failure };
      }
    },
  };
}

async function soak(browser, profile, hostMemory) {
  const { name, build, cyclic } = profile;
  const test = await makePage(browser, build, cyclic);
  const session = await test.context.newCDPSession(test.page);
  try {
    await record({ phase: 'open', profile: name, readyMs: test.readyMs, ...await test.call('snapshot', 0) });
    const start = performance.now();
    const stopAt = start + profile.seconds * 1000;
    const points = [...new Set(checkpoints.filter(value => value <= profile.seconds).concat(profile.seconds))];
    let round = 0;
    let nextSample = sampleMs;
    let nextSweep = sweepMs;
    let lastSweep = 0;
    let entries = 0;
    let payloadBytes = 0;
    let window = [];
    let nextHost = 0;
    let totalCollected = 0;
    async function sample(final = false) {
      const elapsedMs = performance.now() - start;
      const current = await test.call('snapshot', round);
      const heap = await watched(session.send('Runtime.getHeapUsage'), 'V8 heap snapshot');
      if (test.errors.length) throw new Error(test.errors.join('\n'));
      const reached = [];
      while (points.length && elapsedMs >= points[0] * 1000) reached.push(points.shift());
      await record({
        phase: 'sample', profile: name, elapsedMs, round, entries, payloadBytes, totalCollected,
        workers: test.page.workers().length, ...current, jsHeap: heap, checkpoints: reached, window, final,
      });
      window = [];
      if (name === 'acyclic' && elapsedMs >= nextHost) {
        await record({ phase: 'host-memory', elapsedMs, ...await hostMemory.sample() });
        nextHost = elapsedMs + 30000;
      }
      if (reached.length) console.log(`H07 ${name} ${reached.join(', ')} s: ${round} rounds, ${entries} entries, ${current.stats.liveBlockBytes ?? current.stats.liveBlocks} live ${current.stats.liveBlockBytes === null ? 'blocks' : 'bytes'}`);
    }
    while (performance.now() < stopAt) {
      const roundStart = performance.now();
      round++;
      const count = pulseCounts[(round - 1) % pulseCounts.length];
      const value = await test.call('pulse', round, count);
      entries += value.entries;
      payloadBytes += value.payloadBytes;
      window.push({ count, ...value });
      const elapsed = performance.now() - start;
      if (profile.periodic && elapsed >= nextSweep) {
        const before = await test.call('snapshot', round);
        const collected = await test.call('sweep');
        const after = await test.call('snapshot', round);
        const expected = (round - lastSweep) * 12;
        if (collected.blocks !== expected) throw new Error(`Collector freed ${collected.blocks} blocks, expected ${expected}`);
        totalCollected += collected.blocks;
        await record({ phase: 'sweep', profile: name, elapsedMs: elapsed, round, before, after, expected, ...collected });
        lastSweep = round;
        nextSweep = elapsed + sweepMs;
      }
      if (elapsed >= nextSample && performance.now() < stopAt) {
        await sample();
        nextSample = elapsed + sampleMs;
      }
      const pause = Math.min(roundStart + pulseMs, stopAt) - performance.now();
      if (pause > 0) await delay(pause);
    }
    await sample(true);
    const cleanup = await test.call('cleanup');
    const expectedCleanup = cyclic ? (round - lastSweep) * 12 + 3 : 0;
    if (cleanup.collection.blocks !== expectedCleanup || test.errors.length) throw new Error('Final cleanup changed the retained graph or count');
    await record({ phase: 'complete', profile: name, elapsedMs: performance.now() - start, round, expectedCleanup, cleanup });
    await test.call('stop');
  } catch (error) {
    await record({ phase: 'error', profile: name, error: String(error), pageErrors: test.errors });
    throw error;
  } finally {
    await test.context.close();
  }
}

let browser;
let hostMemory;
try {
  browser = await chromium.launch({ channel, headless: true });
  const session = await browser.newBrowserCDPSession();
  await writeFile(join(destination, 'environment.json'), JSON.stringify(await environment(browser, session), null, 2) + '\n');
  await writeFile(join(destination, 'build.json'), manifestBytes);
  for (const build of ['stock', 'telemetry']) await gates(browser, build);
  hostMemory = memoryReader(session);
  const results = await Promise.allSettled(profiles.map(profile => soak(browser, profile, hostMemory)));
  for (const result of results) {
    if (result.status === 'rejected') {
      console.error(result.reason);
      process.exitCode = 1;
    }
  }
} finally {
  hostMemory?.close();
  await browser?.close();
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
}
