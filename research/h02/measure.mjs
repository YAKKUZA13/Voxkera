import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { availableParallelism, cpus, platform, release, totalmem } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h02');
const browserChannel = option('browser', 'msedge');
if (!/^[a-z0-9-]+$/u.test(tag)) throw new Error('Invalid run tag');
const destination = join(root, 'artifacts', tag);
const repeats = smoke ? 1 : 7;
const watchMs = 60_000;
const workloads = ['field', 'particles'];
const workers = smoke ? [0, 2, 8] : [0, 1, 2, 4, 8];
const backends = ['sab', 'compiled', 'erased'];
const sizes = smoke ? [[1_000, 128], [10_000, 48]] : [[1_000, 512], [10_000, 96], [100_000, 12], [1_000_000, 2]];
const cold = { size: 1_000, steps: 4, kernel: 'particles' };
const warmSteps = 8;
const maxAttempts = 3;
const shuffleSeed = 20261201;
const seed = 42;
const tolerance = 1.20;
const sha256 = contents => createHash('sha256').update(contents).digest('hex');
const buildPath = join(root, 'dist', 'build.json');
const build = JSON.parse(await readFile(buildPath, 'utf8'));

for (const [variant, info] of Object.entries(build.inspections)) {
  for (const [name, asset] of Object.entries(info.assets)) {
    if (sha256(await readFile(join(root, 'dist', variant, name))) !== asset.sha256) {
      throw new Error(`Build artifact changed: ${variant}/${name}`);
    }
  }
}

await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(destination);
const record = row => appendFile(join(destination, 'trials.ndjson'), `${JSON.stringify(row)}\n`);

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
  const requested = new URL(req.url, 'http://127.0.0.1').pathname;
  if (requested === '/favicon.ico') {
    res.writeHead(204, headers).end();
    return;
  }
  const type = extname(requested);
  if (!/^\/(compiled|erased)\/(?:index\.html|(?:src|runtime)\/[a-z-]+\.m?js)$/u.test(requested)) {
    res.writeHead(404, headers).end();
    return;
  }
  try {
    const data = await readFile(join(root, 'dist', requested.slice(1)));
    res.writeHead(200, {
      ...headers, 'Content-Type': type === '.html' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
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
  const names = ['@arv/threads', '@arv/threads-check', 'typescript', 'oxc-transform', '@oxc-transform/binding-wasm32-wasi', 'playwright'];
  const files = ['index.html', 'package.json', 'package-lock.json', 'build.mjs', 'measure.mjs', 'tsconfig.json'];
  for (const name of await readdir(join(root, 'src'))) files.push(join('src', name));
  const sourceSha256 = Object.fromEntries(await Promise.all(files.sort().map(async name => [
    name.replaceAll('\\', '/'), sha256(await readFile(join(root, name))),
  ])));
  const system32 = join(process.env.SystemRoot ?? 'C:/Windows', 'System32');
  const system = platform() === 'win32' ? hostCommand(
    join(system32, 'WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-Command', 'Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors | ConvertTo-Json -Compress'],
  ) : null;
  const session = await browser.newBrowserCDPSession();
  const gpu = (await session.send('SystemInfo.getInfo')).gpu.devices.map(({ vendorString, deviceString }) => ({ vendorString, deviceString }));
  await session.detach();
  const powerPlan = platform() === 'win32' ? hostCommand(join(system32, 'powercfg.exe'), ['/getactivescheme']) : null;
  return {
    experiment: 'H02', git: hostCommand('git', ['rev-parse', 'HEAD']), sourceSha256,
    buildSha256: sha256(await readFile(buildPath)),
    upstream: { repository: 'https://github.com/arv/threads', referenceCommit: 'ae84d84ac729d1cd6eaf7ec3f0e61d8408403f4b', packageGitHead: null },
    packages: Object.fromEntries(names.map(name => {
      const { version, integrity } = lock.packages[`node_modules/${name}`];
      return [name, { version, integrity }];
    })),
    timestamp: new Date().toISOString(), node: process.version, os: `${platform()} ${release()} ${process.arch}`,
    browser: { channel: browserChannel, version: browser.version(), headless: true, gpu },
    cpu: cpus()[0]?.model.trim(), processor: system ? JSON.parse(system) : null,
    logicalCpus: cpus().length, availableParallelism: availableParallelism(), memoryBytes: totalmem(),
    powerPlanGuid: powerPlan?.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/iu)?.[0] ?? null,
    smoke, repeats, backends, workers, sizes, workloads, cold, warmSteps, maxAttempts, shuffleSeed, seed, tolerance, watchMs,
  };
}

async function runMode(browser, base) {
  const context = await browser.newContext();
  const page = await context.newPage();
  let seen = 0;
  let phase = 'open';
  let sample = cold;
  let opening;
  let fixtureMs;
  const pageErrors = [];
  page.on('worker', () => seen++);
  page.on('pageerror', error => pageErrors.push(String(error)));
  page.on('console', message => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  const assertPool = () => {
    const live = page.workers().length;
    if (live !== base.workers || seen !== base.workers) {
      throw new Error(`Pool count mismatch: expected ${base.workers}, ${live} live, ${seen} started`);
    }
    return { live, seen };
  };
  try {
    const variant = base.backend === 'erased' ? 'erased' : 'compiled';
    const response = await page.goto(`http://127.0.0.1:${server.address().port}/${variant}/index.html`);
    if (!response?.ok() || response.headers()['cross-origin-opener-policy'] !== 'same-origin' ||
        response.headers()['cross-origin-embedder-policy'] !== 'require-corp') {
      throw new Error('Benchmark page missing or isolation headers incorrect');
    }
    const read = current => evaluate(page, value => globalThis.h02.measure(value), current);
    const prepare = size => evaluate(page, value => globalThis.h02.prepare(value), size);
    opening = await evaluate(page, value => globalThis.h02.open(value.backend, value.workers), base);
    assertPool();
    phase = 'cold';
    fixtureMs = await prepare(cold.size);
    const coldResult = await read(cold);
    await record({ ...base, status: 'pass', phase, sample, ...opening, fixtureMs, ...coldResult, ...assertPool() });
    phase = 'steady';
    for (const [size, steps] of shuffled(sizes, shuffleSeed + base.repetition)) {
      sample = { size, steps: Math.min(warmSteps, steps), kernel: 'particles' };
      fixtureMs = await prepare(size);
      const kernels = shuffled(workloads, shuffleSeed + base.repetition + size);
      for (const kernel of kernels) {
        sample = { ...sample, kernel };
        await read(sample);
        assertPool();
      }
      for (const kernel of kernels) {
        sample = { size, steps, kernel };
        const result = await read(sample);
        await record({ ...base, status: 'pass', phase, sample, fixtureMs, ...result, ...assertPool() });
      }
    }
    if (pageErrors.length) throw new Error(pageErrors.join('\n'));
    await evaluate(page, () => globalThis.h02.close());
    await record({ ...base, status: 'pass', phase: 'complete' });
    return true;
  } catch (error) {
    const message = String(error);
    const status = message.includes('timed out') ? 'timeout' : /mismatch|invalid partition|distinct execution context/iu.test(message) ? 'invalid' : 'error';
    const retry = message.includes('Pool count mismatch');
    await record({ ...base, status, phase, sample, opening, fixtureMs, seen, live: page.workers().length, message, pageErrors, retry });
    console.error(`${base.repetition} ${base.backend}-${base.workers} attempt ${base.attempt} ${status} ${message}`);
    return retry ? null : false;
  } finally {
    await context.close();
  }
}

let browser;
try {
  browser = await chromium.launch({ channel: browserChannel, headless: true });
  await writeFile(join(destination, 'environment.json'), JSON.stringify(await environment(browser), null, 2) + '\n');
  await writeFile(join(destination, 'build.json'), await readFile(buildPath));
  let failures = 0;
  const modes = backends.flatMap(backend => workers.map(workers => ({ backend, workers })));
  for (let repetition = 1; repetition <= repeats; repetition++) {
    for (const mode of shuffled(modes, shuffleSeed + repetition)) {
      let success = null;
      for (let attempt = 1; attempt <= maxAttempts && success === null; attempt++) {
        success = await runMode(browser, { ...mode, repetition, attempt });
      }
      if (success) console.log(`${repetition}/${repeats} ${mode.backend}-${mode.workers} PASS`);
      else failures++;
    }
  }
  if (failures) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()));
}
