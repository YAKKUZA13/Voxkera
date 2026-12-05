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
const tag = option('tag', smoke ? 'smoke' : 'h05');
const channel = option('browser', 'msedge');
if (!/^[a-z0-9-]+$/u.test(tag)) throw new Error('Invalid run tag');
const destination = join(root, 'artifacts', tag);
const repetitions = smoke ? 1 : 7;
const seed = 42;
const orderSeed = 20261201;
const watchMs = 90_000;
const threshold = { speedup: 1.10, winningBlocks: smoke ? 1 : 6 };
const system32 = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
const powershell = join(system32, 'WindowsPowerShell/v1.0/powershell.exe');
const cacheOutput = platform() === 'win32'
  ? hostCommand(powershell, ['-NoProfile', '-File', join(root, 'cache-info.ps1')]) : null;
const cacheDescriptors = cacheOutput ? JSON.parse(cacheOutput) : [];
const lineSizes = new Set(cacheDescriptors.filter(info => info.level === 1 && info.type !== 1).map(info => info.lineBytes));
const assumedLineBytes = lineSizes.size !== 1;
const lineBytes = assumedLineBytes ? 64 : [...lineSizes][0];
if (lineBytes < 16 || lineBytes % 8) throw new Error('Unsupported cache-line width');
const MiB = 1024 ** 2;
const workerCounts = smoke ? [1, 8] : [1, 2, 4, 8];
const layouts = ['aos', 'soa'];
const orders = ['sequential', 'random'];
const operations = ['field', 'particle', 'full'];
const counterSteps = 250_000;
const counterBytes = 16 * lineBytes;
const layoutCases = (bytes, steps) => layouts.flatMap(layout => orders.flatMap(order =>
  operations.map(operation => ({ kind: 'layout', bytes, steps, layout, order, operation }))));
const counterCases = steps => [false, true].flatMap(atomic => ['compact', 'compact-shifted', 'padded'].map(placement =>
  ({ kind: 'counter', bytes: counterBytes, steps, atomic, placement })));
const arrayCases = (bytes, steps) => [false, true].flatMap(atomic => ['contiguous', 'interleaved'].map(placement =>
  ({ kind: 'array', bytes, steps, atomic, placement })));
function group(samples) {
  const { kind, bytes } = samples[0];
  return { kind, bytes, samples };
}
const matrix = [
  ...(smoke ? [[1, 8], [128, 1]] : [[1, 64], [16, 4], [64, 1], [128, 1]])
    .map(([size, steps]) => group(layoutCases(size * MiB, steps))),
  group(counterCases(smoke ? 20_000 : counterSteps)),
  ...(smoke ? [[1, 1]] : [[1, 8], [16, 1]]).map(([size, steps]) => group(arrayCases(size * MiB, steps))),
];
const warm = [
  group(layoutCases(MiB, 8)),
  group(counterCases(20_000)),
  group(arrayCases(MiB, 1)),
];
const hash = data => createHash('sha256').update(data).digest('hex');
const manifestBytes = await readFile(join(root, 'dist', 'build.json'));
const manifest = JSON.parse(manifestBytes);
for (const [file, digest] of Object.entries(manifest)) {
  if (hash(await readFile(join(root, 'dist', file))) !== digest) throw new Error(`Build file changed: ${file}`);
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
  const file = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
  if (file === 'favicon.ico') {
    res.writeHead(204, headers).end();
    return;
  }
  if (!Object.hasOwn(manifest, file)) {
    res.writeHead(404, headers).end();
    return;
  }
  try {
    const data = await readFile(join(root, 'dist', file));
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
    'index.html', 'package.json', 'package-lock.json', 'build.mjs', 'measure.mjs', 'cache-info.ps1',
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
    experiment: 'H05', git: hostCommand('git', ['rev-parse', 'HEAD']), sourceSha256,
    buildSha256: hash(manifestBytes),
    packages: Object.fromEntries(['playwright'].map(name => {
      const { version, integrity } = lock.packages[`node_modules/${name}`];
      return [name, { version, integrity }];
    })),
    timestamp: new Date().toISOString(), node: process.version, os: `${platform()} ${release()} ${process.arch}`,
    browser: { channel, version: browser.version(), headless: true, gpu },
    cpu: cpus()[0]?.model.trim(), processor: processor ? JSON.parse(processor) : null,
    logicalCpus: cpus().length, availableParallelism: availableParallelism(), memoryBytes: totalmem(),
    powerPlanGuid: power?.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu)?.[0] ?? null,
    cache: { lineBytes, assumed: assumedLineBytes, descriptors: cacheDescriptors },
    smoke, repetitions, seed, orderSeed, watchMs, threshold, workerCounts, matrix, warm,
  };
}

async function runMode(browser, base) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let created = 0;
  let phase = 'open';
  let sample;
  const pageErrors = [];
  page.on('worker', () => created++);
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  const counts = () => {
    const live = page.workers().length;
    if (created !== base.workers || live !== base.workers) {
      throw new Error(`Unexpected workers: ${live} live, ${created} created`);
    }
    return { live, created };
  };
  const prepare = current => evaluate(
    page, input => globalThis.h05.prepare(input.kind, input.bytes), { kind: current.kind, bytes: current.bytes },
  );
  const measure = sample => evaluate(page, input => globalThis.h05.measure(input), sample);
  try {
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    if (!response?.ok() || response.headers()['cross-origin-opener-policy'] !== 'same-origin' ||
        response.headers()['cross-origin-embedder-policy'] !== 'require-corp') throw new Error('Missing isolation headers');
    const readyMs = await evaluate(page, input => globalThis.h05.open(input.workers, input.lineBytes), { ...base, lineBytes });
    await record({ ...base, status: 'pass', phase, readyMs, ...counts() });
    phase = 'warm';
    for (const current of warm) {
      await prepare(current);
      for (sample of shuffled(current.samples, orderSeed + base.block)) await measure(sample);
    }
    phase = 'steady';
    for (const current of shuffled(matrix, orderSeed + base.block * 7)) {
      const fixtureMs = await prepare(current);
      for (sample of shuffled(current.samples, orderSeed + base.block + current.bytes)) {
        const result = await measure(sample);
        await record({ ...base, status: 'pass', phase, sample, fixtureMs, ...counts(), ...result });
      }
    }
    if (pageErrors.length) throw new Error(pageErrors.join('\n'));
    const finalCounts = counts();
    await evaluate(page, () => globalThis.h05.close());
    await record({ ...base, status: 'pass', phase: 'complete', ...finalCounts });
    console.log(`${base.block}/${repetitions} ${base.workers} workers PASS`);
    return true;
  } catch (error) {
    await record({ ...base, status: 'error', phase, sample, created, message: String(error), pageErrors });
    console.error(`${base.block}/${repetitions} ${base.workers} workers: ${error}`);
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
    for (const workers of shuffled(workerCounts, orderSeed + block)) {
      if (!await runMode(browser, { workers, block })) failures++;
    }
  }
  if (failures) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
}
