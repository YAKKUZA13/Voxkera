import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h11');
const channel = option('browser', 'msedge');
const blocks = smoke ? 1 : 7;
const samples = smoke ? 1 : 16;
const warmup = smoke ? 1 : 2;
const workers = 4;
const modes = ['seq', 'transfer', 'arv'];
assert.ok(/^[a-z0-9-]+$/u.test(tag));
const configurations = [16, 32].flatMap(side => [
  ...[1, 2, 4, 8].map(count => ({ side, fixture: 'mixed', count, workload: 'load' })),
  ...['empty', 'solid'].map(fixture => ({ side, fixture, count: 4, workload: 'load' })),
  { side, fixture: 'mixed', count: 2, workload: 'edit' },
]);
const digest = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(root, 'dist', 'build.json'));
const build = JSON.parse(buildBytes);
for (const [file, hash] of Object.entries(build.engine)) assert.equal(digest(await readFile(join(root, file))), hash);
const assets = new Map(await Promise.all(Object.entries(build.files).map(async ([name, info]) => {
  const data = await readFile(join(root, 'dist', name));
  assert.equal(digest(data), info.sha256, name);
  return [`/${name}`, data];
})));
const output = join(root, 'artifacts', tag);
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(output);
await writeFile(join(output, 'build.json'), buildBytes);
const record = row => appendFile(join(output, 'trials.ndjson'), JSON.stringify(row) + '\n');

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store',
};
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const data = assets.get(path);
  if (!data) return response.writeHead(path === '/favicon.ico' ? 204 : 404, headers).end();
  response.writeHead(200, {
    ...headers, 'Content-Type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(data);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const url = `http://127.0.0.1:${server.address().port}/index.html`;

function shuffled(input, seed) {
  const output = input.slice();
  let state = seed | 0;
  for (let i = output.length - 1; i > 0; i--) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const target = (state >>> 0) % (i + 1);
    [output[i], output[target]] = [output[target], output[i]];
  }
  return output;
}

async function timed(promise, name) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Watchdog: ${name}`)), 30000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function withPage(browser, operation) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = [];
    let active = 0, peak = 0;
    page.on('worker', worker => {
      peak = Math.max(peak, ++active);
      worker.once('close', () => { active--; });
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const response = await page.goto(url);
    assert.ok(response?.ok());
    assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
    assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
    const call = (name, ...args) =>
      timed(page.evaluate(({ name, args }) => globalThis.h11[name](...args), { name, args }), name);
    await operation(call, () => peak);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const order = Array.from({ length: blocks }, (_, block) => ({
  modes: shuffled(modes, 20261202 + block * 161),
  cases: shuffled(configurations, 7907 + block * 83),
}));
let browser;
try {
  browser = await chromium.launch({ channel, headless: true });
  const session = await browser.newBrowserCDPSession();
  const version = await session.send('Browser.getVersion');
  await session.detach();
  const files = ['index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'build.mjs', 'measure.mjs', 'check.mjs',
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`)];
  const sourceSha256 = Object.fromEntries(await Promise.all(files.sort().map(async name => [name, digest(await readFile(join(root, name)))])));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const packages = Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(name =>
    [name, lock.packages[`node_modules/${name}`].version]));
  const env = {
    experiment: 'H11', timestamp: new Date().toISOString(), node: process.version,
    os: `${platform()} ${release()} ${process.arch}`, cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length, memoryBytes: totalmem(), browser: { channel, version: browser.version(), product: version.product, headless: true },
    packages, sourceSha256, buildSha256: digest(buildBytes), modes, workers, configurations, order, blocks, samples, warmup, smoke,
    engineBase: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  };
  await writeFile(join(output, 'environment.json'), JSON.stringify(env, null, 2) + '\n');
  for (const [block, options] of order.entries()) {
    for (const mode of options.modes) {
      await withPage(browser, async (call, workerPeak) => {
        await record({ phase: 'open', block, mode, ...(await call('open', mode, workers)) });
        if (block === 0) {
          for (const side of [16, 32]) await record({ phase: 'race', mode, side, checks: await call('races', side) });
        }
        for (const config of options.cases) {
          const seed = 417 + block * 107;
          await call('prepare', { ...config, seed });
          for (let i = 0; i < warmup; i++) await call('batch', config);
          const timings = [];
          for (let i = 0; i < samples; i++) timings.push(await call('batch', config));
          await record({ phase: 'trial', block, mode, config, seed, workerPeak: workerPeak(), timings });
        }
        await call('close');
      });
      console.log(`H11 block ${block + 1}/${blocks} checked ${mode}`);
    }
  }
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
