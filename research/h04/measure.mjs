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
const tag = option('tag', smoke ? 'smoke' : 'h04');
const channel = option('browser', 'msedge');
if (!/^[a-z0-9-]+$/u.test(tag)) throw new Error('Invalid run tag');
const destination = join(root, 'artifacts', tag);
const repetitions = smoke ? 1 : 7;
const seed = 42;
const orderSeed = 20261201;
const watchMs = 90_000;
const threshold = { speedup: 1.10, winningBlocks: smoke ? 1 : 6, consecutiveSizes: 2 };
const KiB = 1024;
const MiB = KiB * KiB;
const maxBytes = 128 * MiB;
const modes = ['C', 'D', 'E', 'F'];
const large = (smoke ? [1, 128] : [1, 16, 64, 128]).map(size => size * MiB);
const resident = smoke ? [64, ...large] : [
  64, KiB, 4 * KiB, 16 * KiB, 64 * KiB, 256 * KiB, MiB, 4 * MiB, 16 * MiB, 64 * MiB, maxBytes,
];
const matrix = Object.entries({ resident, staged: large, nested: large }).flatMap(([origin, sizes]) =>
  sizes.map(bytes => ({
    origin, bytes,
    reads: origin === 'nested' ? ['scan'] : ['probe', 'scan'],
    requests: smoke ? 1
      : origin === 'nested' ? bytes > 16 * MiB ? 3 : bytes > MiB ? 5 : 10
      : bytes > 16 * MiB ? 10 : bytes > MiB ? 16 : 24,
  })),
);
const cold = { origin: 'resident', bytes: 64 * KiB, read: 'probe', requests: 1 };
const warm = [
  { origin: 'resident', bytes: MiB, read: 'probe', requests: 6 },
  { origin: 'resident', bytes: MiB, read: 'scan', requests: 6 },
  { origin: 'nested', bytes: MiB, read: 'scan', requests: 3 },
];
const timingColumns = ['fullMs', 'prepareMs', 'roundTripMs', 'postMs', 'deliveryMs', 'workerMs', 'readMs', 'ackMs'];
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
    experiment: 'H04', git: hostCommand('git', ['rev-parse', 'HEAD']), sourceSha256,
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
    smoke, repetitions, seed, orderSeed, watchMs, threshold,
    maxBytes, modes, matrix, cold, warm, timingColumns,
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
    if (created !== live || live < 1 || (base.backend !== 'F' && live !== 1)) {
      throw new Error(`Unexpected workers: ${live} live, ${created} created`);
    }
    return { live, created };
  };
  const prepare = current => evaluate(page, input => globalThis.h04.prepare(input), current);
  const measure = (read, requests, proof = false) => evaluate(
    page, input => globalThis.h04.measure(input.read, input.requests, input.proof),
    { read, requests, proof },
  );
  async function recordSeries(current, fixtureMs, proof = false, opening = {}) {
    sample = current;
    const result = await measure(sample.read, sample.requests, proof);
    await record({ ...base, status: 'pass', phase, sample, fixtureMs, ...opening, ...counts(), ...result });
  }
  try {
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/index.html`);
    if (!response?.ok() || response.headers()['cross-origin-opener-policy'] !== 'same-origin' ||
        response.headers()['cross-origin-embedder-policy'] !== 'require-corp') throw new Error('Missing isolation headers');
    const opening = await evaluate(page, input => globalThis.h04.open(input.backend, input.maxBytes), { ...base, maxBytes });
    phase = 'cold';
    await recordSeries(cold, await prepare(cold), false, opening);
    phase = 'warm';
    for (const current of warm) {
      sample = current;
      await recordSeries(current, await prepare(current));
    }
    for (const fixture of shuffled(matrix, orderSeed + base.block * 7)) {
      const { origin, bytes, reads, requests } = fixture;
      phase = 'gate';
      sample = { origin, bytes, read: 'scan', requests: 1 };
      const fixtureMs = await prepare(sample);
      await recordSeries(sample, fixtureMs, true);
      phase = 'steady';
      for (const read of shuffled(reads, orderSeed + base.block + bytes)) {
        await recordSeries({ origin, bytes, read, requests }, fixtureMs);
      }
    }
    if (pageErrors.length) throw new Error(pageErrors.join('\n'));
    const finalCounts = counts();
    await evaluate(page, () => globalThis.h04.close());
    await record({ ...base, status: 'pass', phase: 'complete', ...finalCounts });
    console.log(`${base.block}/${repetitions} ${base.backend} PASS, ${created} workers created`);
    return true;
  } catch (error) {
    await record({ ...base, status: 'error', phase, sample, created, message: String(error), pageErrors });
    console.error(`${base.block}/${repetitions} ${base.backend}: ${error}`);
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
    for (const backend of shuffled(modes, orderSeed + block)) {
      if (!await runMode(browser, { backend, block })) failures++;
    }
  }
  if (failures) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
}
