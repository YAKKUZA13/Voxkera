import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { availableParallelism, cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h06');
const channel = option('browser', 'msedge');
if (!/^[a-z0-9-]+$/u.test(tag)) throw new Error('Invalid run tag');
const destination = join(root, 'artifacts', tag);
const repetitions = smoke ? 1 : 7;
const trials = smoke ? 1 : 3;
const seed = 42;
const orderSeed = 20261201;
const watchMs = 90_000;
const threshold = { speedup: 1.10, winningBlocks: smoke ? 1 : 6 };
const system32 = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
const powershell = join(system32, 'WindowsPowerShell/v1.0/powershell.exe');
const modes = ['compiled', 'erased', 'typed'];
const workloads = ['read', 'write', 'walk', 'nested', 'typed-call', 'boxed-call', 'numbers', 'numeric'];
const sizes = smoke ? [[16, 64], [65536, 1]] : [[16, 8192], [1024, 128], [65536, 2]];
const maxCount = Math.max(...sizes.map(([count]) => count));
const matrix = workloads.flatMap(workload => sizes.map(([count, passes]) => ({ workload, count, passes, seed })));
const warm = workloads.map(workload => ({ workload, count: 1024, passes: 8, seed }));
const warmTrials = 3;

function gatesFor(block) {
  let state = Math.imul(block, 0x9e3779b9) ^ seed;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state;
  };
  const edgeCases = [
    { count: 0, passes: 3, seed: -1 }, { count: 7, passes: 0, seed: 1 },
    { count: 1, passes: 1, seed: -1024 }, { count: 32, passes: 5, seed: 1023 },
  ];
  const generated = Array.from({ length: 8 }, () => ({
    count: 1 + (next() & 63), passes: 1 + (next() & 7), seed: next(),
  }));
  return workloads.flatMap(workload => [...edgeCases, ...generated].map((sample, gate) => ({ workload, gate, ...sample })));
}

const gates = Array.from({ length: repetitions }, (_, i) => gatesFor(i + 1));
const hash = data => createHash('sha256').update(data).digest('hex');
const manifestBytes = await readFile(join(root, 'dist', 'build.json'));
const { inspections } = JSON.parse(manifestBytes);
for (const [variant, build] of Object.entries(inspections)) {
  for (const [file, { sha256 }] of Object.entries(build.assets)) {
    if (hash(await readFile(join(root, 'dist', variant, file))) !== sha256) throw new Error(`Build file changed: ${variant}/${file}`);
  }
}

await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(destination);
const record = row => appendFile(join(destination, 'trials.ndjson'), JSON.stringify(row) + '\n');

function shuffled(items, seed) {
  const order = [...items];
  for (let i = order.length - 1; i > 0; i--) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

async function evaluate(page, callback, input) {
  let timer;
  try {
    return await Promise.race([
      page.evaluate(callback, input),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Browser operation timed out')), watchMs);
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
  const variant = pathname.slice(0, split);
  const file = pathname.slice(split + 1);
  if (!Object.hasOwn(inspections, variant) || !Object.hasOwn(inspections[variant].assets, file)) {
    res.writeHead(404, headers).end();
    return;
  }
  try {
    const data = await readFile(join(root, 'dist', variant, file));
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

function hostCommand(executable, args) {
  try {
    return execFileSync(executable, args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

async function environment(browser) {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const source = [
    'index.html', 'package.json', 'package-lock.json', 'build.mjs', 'measure.mjs', 'tsconfig.json',
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`),
  ];
  const sourceSha256 = Object.fromEntries(await Promise.all(source.sort().map(async file => [
    file, hash(await readFile(join(root, file))),
  ])));
  const processor = platform() === 'win32' ? hostCommand(
    powershell,
    ['-NoProfile', '-Command', 'Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors | ConvertTo-Json -Compress'],
  ) : null;
  const power = platform() === 'win32' ? hostCommand(join(system32, 'powercfg.exe'), ['/getactivescheme']) : null;
  const cdp = await browser.newBrowserCDPSession();
  const gpu = (await cdp.send('SystemInfo.getInfo')).gpu.devices.map(({ deviceString }) => deviceString);
  await cdp.detach();
  return {
    experiment: 'H06', git: hostCommand('git', ['rev-parse', 'HEAD']), sourceSha256,
    buildSha256: hash(manifestBytes),
    packages: Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'oxc-transform', '@oxc-transform/binding-wasm32-wasi', 'playwright'].map(name => {
      const { version, integrity } = lock.packages[`node_modules/${name}`];
      return [name, { version, integrity }];
    })),
    timestamp: new Date().toISOString(), node: process.version, os: `${platform()} ${release()} ${process.arch}`,
    browser: { channel, version: browser.version(), headless: true, gpu },
    cpu: cpus()[0]?.model.trim(), processor: processor ? JSON.parse(processor) : null,
    logicalCpus: cpus().length, availableParallelism: availableParallelism(), memoryBytes: totalmem(),
    powerPlanGuid: power?.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu)?.[0] ?? null,
    smoke, repetitions, trials, seed, orderSeed, watchMs, threshold,
    modes, workloads, sizes, maxCount, matrix, warm, warmTrials, gates,
  };
}

async function runMode(browser, base) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let phase = 'open';
  let sample;
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  const measure = (sample, repeats, timed) => evaluate(
    page, input => globalThis.h06.measure(input.sample, input.repeats, input.timed), { sample, repeats, timed },
  );
  try {
    const variant = base.mode === 'erased' ? 'erased' : 'compiled';
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/${variant}/index.html`);
    if (!response?.ok() || response.headers()['cross-origin-opener-policy'] !== 'same-origin' ||
        response.headers()['cross-origin-embedder-policy'] !== 'require-corp') throw new Error('Missing isolation headers');
    const ready = await evaluate(page, input => globalThis.h06.open(input.mode, input.maxCount), { ...base, maxCount });
    await record({ ...base, status: 'pass', phase, ...ready });
    phase = 'warm';
    for (sample of shuffled(warm, orderSeed + base.block)) await measure(sample, warmTrials, false);
    phase = 'gate';
    for (sample of gates[base.block - 1]) {
      const result = await measure(sample, 1, false);
      await record({ ...base, status: 'pass', phase, sample, ...result });
    }
    phase = 'steady';
    for (sample of shuffled(matrix, orderSeed + base.block * 7)) {
      const result = await measure(sample, trials, true);
      await record({ ...base, status: 'pass', phase, sample, ...result });
    }
    if (pageErrors.length) throw new Error(pageErrors.join('\n'));
    if (page.workers().length) throw new Error('Unexpected worker in the single-realm test');
    await record({ ...base, status: 'pass', phase: 'complete' });
    console.log(`${base.block}/${repetitions} ${base.mode} PASS`);
    return true;
  } catch (error) {
    await record({ ...base, status: 'error', phase, sample, message: String(error), pageErrors });
    console.error(`${base.block}/${repetitions} ${base.mode}: ${error}`);
    return false;
  } finally {
    await context.close();
  }
}

let browser;
try {
  browser = await chromium.launch({ channel, headless: true });
  await writeFile(join(destination, 'environment.json'), JSON.stringify(await environment(browser), null, 2) + '\n');
  await writeFile(join(destination, 'build.json'), manifestBytes);
  let failures = 0;
  for (let block = 1; block <= repetitions; block++) {
    for (const mode of shuffled(modes, orderSeed + block)) {
      if (!await runMode(browser, { mode, block })) failures++;
    }
  }
  if (failures) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
}
