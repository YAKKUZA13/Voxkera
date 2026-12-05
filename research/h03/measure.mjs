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
const tag = option('tag', smoke ? 'smoke' : 'h03');
const channel = option('browser', 'msedge');
if (!/^[a-z0-9-]+$/u.test(tag)) throw new Error('Invalid run tag');
const destination = join(root, 'artifacts', tag);
const repetitions = smoke ? 1 : 7;
const requests = smoke ? 3 : 24;
const freshRequests = smoke ? 1 : 5;
const seed = 42;
const orderSeed = 20261201;
const watchMs = 60_000;
const threshold = { speedup: 1.10, winningBlocks: smoke ? 1 : 6, consecutiveSizes: 2 };
const fixedItems = 64;
const fixedGrain = 1024;
const grains = smoke ? [0, 64, 1024, 16384, 65536] : [
  0, 1, 4, 16, 32, 64, 96, 128, 192, 256, 384, 512, 768, 1024,
  1536, 2048, 3072, 4096, 6144, 8192, 12288, 16384, 32768, 65536,
];
const batchSizes = smoke ? [8, 64, 256] : [8, 16, 32, 64, 128, 256, 512, 1024];
const workers = smoke ? [1, 4] : [1, 2, 4, 8];
const modes = [
  { backend: 'seq', workers: 0 },
  ...['native', 'arv'].flatMap(backend => workers.map(workers => ({ backend, workers }))),
  ...[1, 4].map(workers => ({ backend: 'fresh', workers })),
];
const matrix = [false, true].flatMap(skewed => [
  ...grains.map(grain => ({ items: fixedItems, grain, skewed })),
  ...batchSizes.filter(items => items !== fixedItems).map(items => ({ items, grain: fixedGrain, skewed })),
]);
const cold = { items: fixedItems, grain: 64, skewed: false };
const freshCases = [cold, { items: fixedItems, grain: 65536, skewed: false }];
const warm = [false, true].map(skewed => ({ items: fixedItems, grain: 8192, skewed }));
const warmRequests = 6;
const timingColumns = ['e2eMs', 'dispatchMs', 'kernelSpanMs', 'joinMs', 'sumKernelMs', 'usedWorkers', 'spawnMs'];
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

function clockGroup({ items, grain }) {
  const work = items * grain;
  if (work <= 4096) return 128;
  if (work <= 16384) return 16;
  if (work <= 65536) return 4;
  return 1;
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
    'index.html', 'package.json', 'package-lock.json', 'build.mjs', 'measure.mjs',
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`),
  ];
  const sourceSha256 = Object.fromEntries(await Promise.all(source.sort().map(async file => [
    file, hash(await readFile(join(root, file))),
  ])));
  const system32 = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
  const processor = platform() === 'win32' ? hostCommand(
    join(system32, 'WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-Command', 'Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors | ConvertTo-Json -Compress'],
  ) : null;
  const power = platform() === 'win32' ? hostCommand(join(system32, 'powercfg.exe'), ['/getactivescheme']) : null;
  const cdp = await browser.newBrowserCDPSession();
  const gpu = (await cdp.send('SystemInfo.getInfo')).gpu.devices.map(({ deviceString }) => deviceString);
  await cdp.detach();
  return {
    experiment: 'H03', git: hostCommand('git', ['rev-parse', 'HEAD']), sourceSha256,
    buildSha256: hash(manifestBytes),
    packages: Object.fromEntries(['@arv/threads', 'playwright'].map(name => {
      const { version, integrity } = lock.packages[`node_modules/${name}`];
      return [name, { version, integrity }];
    })),
    timestamp: new Date().toISOString(), node: process.version, os: `${platform()} ${release()} ${process.arch}`,
    browser: { channel, version: browser.version(), headless: true, gpu },
    cpu: cpus()[0]?.model.trim(), processor: processor ? JSON.parse(processor) : null,
    logicalCpus: cpus().length, availableParallelism: availableParallelism(), memoryBytes: totalmem(),
    powerPlanGuid: power?.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu)?.[0] ?? null,
    smoke, repetitions, requests, freshRequests, seed, orderSeed, watchMs, threshold,
    fixedItems, fixedGrain, grains, batchSizes, modes, matrix, cold, freshCases, warm, warmRequests, timingColumns,
  };
}

async function runMode(browser, base) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let created = 0;
  let phase = 'open';
  let sample = cold;
  const pageErrors = [];
  page.on('worker', () => created++);
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  const counts = () => {
    const live = page.workers().length;
    if ((base.backend === 'seq' && (live || created)) ||
        (base.backend === 'native' && (live !== base.workers || created !== base.workers)) ||
        (base.backend === 'arv' && (live < base.workers || live !== created))) {
      throw new Error(`Unexpected pool state: ${base.workers} requested, ${live} live, ${created} created`);
    }
    return { live, created };
  };
  const measure = (sample, requests, clockGroup) => evaluate(
    page, input => globalThis.h03.measure(input.sample, input.requests, input.clockGroup),
    { sample, requests, clockGroup },
  );
  try {
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    if (!response?.ok() || response.headers()['cross-origin-opener-policy'] !== 'same-origin' ||
        response.headers()['cross-origin-embedder-policy'] !== 'require-corp') throw new Error('Missing isolation headers');
    const opening = await evaluate(page, input => globalThis.h03.open(input), base);
    if (base.backend === 'fresh') {
      phase = 'fresh';
      for (const current of shuffled(freshCases, orderSeed + base.block)) {
        sample = current;
        const result = await measure(sample, freshRequests, 1);
        const { live, created } = counts();
        await record({ ...base, status: 'pass', phase, sample, clockGroup: 1, live, created, ...result });
      }
      if (created !== base.workers * freshRequests * freshCases.length) throw new Error('Unexpected count of fresh workers');
    } else {
      phase = 'cold';
      const first = await measure(sample, 1, 1);
      await record({ ...base, status: 'pass', phase, sample, clockGroup: 1, ...opening, ...counts(), ...first });
      phase = 'warm';
      for (const current of warm) {
        sample = current;
        await measure(current, warmRequests, 1);
      }
      phase = 'steady';
      for (const current of shuffled(matrix, orderSeed + base.block * 7)) {
        sample = current;
        const group = base.backend === 'seq' ? clockGroup(sample) : 1;
        const before = counts().live;
        const result = await measure(sample, requests, group);
        await record({ ...base, status: 'pass', phase, sample, clockGroup: group, liveBefore: before, ...counts(), ...result });
      }
    }
    if (pageErrors.length) throw new Error(pageErrors.join('\n'));
    const finalCounts = counts();
    await evaluate(page, () => globalThis.h03.close());
    await record({ ...base, status: 'pass', phase: 'complete', ...finalCounts });
    console.log(`${base.block}/${repetitions} ${base.backend}-${base.workers} PASS, ${created} workers created`);
    return true;
  } catch (error) {
    await record({ ...base, status: 'error', phase, sample, created, message: String(error), pageErrors });
    console.error(`${base.block}/${repetitions} ${base.backend}-${base.workers}: ${error}`);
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
      if (!await runMode(browser, { ...mode, block })) failures++;
    }
  }
  if (failures) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
}
