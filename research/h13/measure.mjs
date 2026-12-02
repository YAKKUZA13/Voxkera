import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DIMENSIONS, PROFILES, TOLERANCES } from './src/fixture.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h13');
const channel = option('browser', 'msedge');
const blocks = Number(option('blocks', smoke ? 1 : 7));
const sampleCount = smoke ? 3 : 16;
const warmup = smoke ? 1 : 6;
const explicitSizes = option('sizes', '').split(',').filter(Boolean).map(Number);
const sizes = explicitSizes.length ? explicitSizes : smoke ? [64, 4096] :
  [64, 256, 1024, 2048, 4096, 8192, 16384, 65536, 262144];
const coldSize = 64;
const modes = ['ts32', 'sab', 'arv', 'webgpu', 'ts64'];
const lanes = 4;
assert.ok(/^[a-z0-9-]+$/u.test(tag) && Number.isInteger(blocks) && blocks >= 1);
assert.ok(sizes.every((size, index) => Number.isInteger(size) && size >= 32 && size <= 1048576 &&
  (index === 0 || size > sizes[index - 1])), 'Expected ascending batch sizes in [32, 1048576]');
const digest = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(root, 'dist', 'build.json'));
const build = JSON.parse(buildBytes);
const assets = new Map(await Promise.all(Object.entries(build.files).map(async ([name, info]) => {
  const data = await readFile(join(root, 'dist', name));
  assert.equal(digest(data), info.sha256, name);
  assert.equal(data.length, info.bytes, name);
  return [`/${name}`, data];
})));
const dest = join(root, 'artifacts', tag);
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(dest);
await writeFile(join(dest, 'build.json'), buildBytes);
const record = row => appendFile(join(dest, 'trials.ndjson'), JSON.stringify(row) + '\n');

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store',
};
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const data = assets.get(path);
  if (!data) return response.writeHead(path === '/favicon.ico' ? 204 : 404, headers).end();
  const content = path.endsWith('.html') ? 'text/html' : path.endsWith('.wgsl') ? 'text/plain' : 'text/javascript';
  response.writeHead(200, { ...headers, 'Content-Type': `${content}; charset=utf-8` }).end(data);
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
function watchdog(promise, name) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Watchdog: ${name}`)), 30000);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function withPage(browser, operation) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = [];
    let active = 0;
    let peak = 0;
    page.on('worker', worker => {
      peak = Math.max(peak, ++active);
      worker.once('close', () => { active--; });
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const loadStart = performance.now();
    const response = await page.goto(url);
    const pageMs = performance.now() - loadStart;
    assert.ok(response?.ok());
    assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
    assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
    const call = (name, ...args) =>
      watchdog(page.evaluate(({ name, args }) => globalThis.h13[name](...args), { name, args }), name);
    await operation(call, () => peak, pageMs);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const order = Array.from({ length: blocks }, (_, block) => ({
  modes: shuffled(modes, 20261202 + block * 149),
  profiles: shuffled(PROFILES.map(p => p.id), 373 + block * 35),
  sizes: shuffled(sizes, 7907 + block * 67),
}));
let browser;
try {
  browser = await chromium.launch({ channel, headless: true });
  const session = await browser.newBrowserCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  await session.detach();
  const sources = ['build.mjs', 'measure.mjs', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json',
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`)];
  const sourceSha256 = Object.fromEntries(await Promise.all(sources.sort().map(async name => [name, digest(await readFile(join(root, name)))])));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const packages = Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(name =>
    [name, lock.packages[`node_modules/${name}`].version]));
  const env = {
    experiment: 'H13', timestamp: new Date().toISOString(), node: process.version,
    os: `${platform()} ${release()} ${process.arch}`, cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length, memoryBytes: totalmem(),
    browser: { channel, version: browser.version(), headless: true, devices: gpu.devices, renderer: gpu.auxAttributes?.glRenderer },
    packages, sourceSha256, buildSha256: digest(buildBytes), modes, profiles: PROFILES, dimensions: DIMENSIONS,
    tolerances: TOLERANCES, sizes, coldSize, order, blocks, sampleCount, warmup, lanes, smoke,
  };
  await writeFile(join(dest, 'environment.json'), JSON.stringify(env, null, 2) + '\n');
  for (const [block, conditions] of order.entries()) {
    for (const mode of conditions.modes) {
      await withPage(browser, async (call, workerPeak, pageMs) => {
        const open = await call('open', mode, lanes);
        await record({ phase: 'open', mode, block, pageMs, ...open });
        if (open.unsupported) {
          console.log(`H13 ${mode} unsupported: ${open.unsupported}`);
          return;
        }
        await call('prepareProfile', PROFILES[0], coldSize);
        await record({ phase: 'cold', mode, block, profile: PROFILES[0].id, size: coldSize,
          ...await call('measure', coldSize, 0, 0) });
        for (const profileId of conditions.profiles) {
          const profile = PROFILES.find(item => item.id === profileId);
          const fixture = await call('prepareProfile', profile, Math.max(...sizes));
          await record({ phase: 'fixture', mode, block, profile: profileId, ...fixture });
          for (const size of conditions.sizes) {
            const values = await call('measure', size, warmup, sampleCount);
            await record({ phase: 'trial', mode, block, profile: profileId, size, workerPeak: workerPeak(), ...values });
          }
        }
        await call('close');
      });
      console.log(`H13 block ${block + 1}/${blocks} ${mode} complete`);
    }
  }
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
