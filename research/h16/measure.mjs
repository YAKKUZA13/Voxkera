import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { BENCH_LENGTH, CANCEL_LENGTH, GATES, MODES, SEED, STRIDES } from './src/contract.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h16');
const channel = option('browser', 'msedge');
const blocks = Number(option('blocks', smoke ? 1 : 7));
const sampleCount = smoke ? 3 : 24;
const warmup = smoke ? 1 : 4;
assert.ok(/^[a-z0-9-]+$/u.test(tag) && Number.isInteger(blocks) && blocks >= 1);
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
await mkdir(join(dest, '..'), { recursive: true });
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
  for (let index = output.length - 1; index > 0; index--) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const target = (state >>> 0) % (index + 1);
    [output[index], output[target]] = [output[target], output[index]];
  }
  return output;
}

async function timed(promise, name) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Watchdog: ${name}`)), 15000);
    })]);
  } finally { clearTimeout(timer); }
}

let browser;
try {
  browser = await chromium.launch({ channel, headless: true });
  const sources = ['build.mjs', 'measure.mjs', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json',
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`)];
  const sourceSha256 = Object.fromEntries(await Promise.all(sources.sort().map(async name => [name, digest(await readFile(join(root, name)))])));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const packages = Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(name =>
    [name, lock.packages[`node_modules/${name}`].version]));
  const order = Array.from({ length: blocks }, (_, block) => ({
    modes: block % 2 === 0 ? MODES : MODES.slice().reverse(),
    strides: shuffled(STRIDES, 17397 + block * 23513),
    cancelStrides: shuffled(STRIDES.slice(1), 27193 + block * 23513),
  }));
  const env = {
    experiment: 'H16', timestamp: new Date().toISOString(), node: process.version,
    os: `${platform()} ${release()} ${process.arch}`, cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length, memoryBytes: totalmem(), browser: { channel, version: browser.version(), headless: true },
    packages, sourceSha256, buildSha256: digest(buildBytes), modes: MODES, strides: STRIDES, gates: GATES,
    blocks, sampleCount, warmup, order, smoke, benchLength: BENCH_LENGTH, cancelLength: CANCEL_LENGTH, seed: SEED,
  };
  await writeFile(join(dest, 'environment.json'), JSON.stringify(env, null, 2) + '\n');
  for (const [block, options] of order.entries()) {
    for (const mode of options.modes) {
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
        const response = await page.goto(url);
        assert.ok(response?.ok());
        assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
        assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
        const call = (name, ...args) =>
          timed(page.evaluate(({ name, args }) => globalThis.h16[name](...args), { name, args }), `${mode}/${name}`);
        const initial = await call('open', mode);
        await record({ phase: 'open', mode, block, ...initial });
        for (const stride of options.strides) {
          const values = await call('checkpoint', stride, sampleCount, warmup);
          await record({ phase: 'checkpoint', mode, block, stride, values });
        }
        for (const stride of options.cancelStrides) {
          const values = await call('runningCancel', stride, sampleCount, warmup);
          await record({ phase: 'cancel', mode, block, stride, values });
        }
        for (const gate of GATES) {
          const value = await call('gate', gate);
          await record({ phase: 'gate', mode, block, gate, ...value });
        }
        const resources = await call('resources');
        const deadline = performance.now() + 2000;
        while (active && performance.now() < deadline) await delay(10);
        assert.equal(active, 0, 'Workers remained active after close');
        assert.deepEqual(errors, []);
        await record({ phase: 'close', mode, block, active, peak, resources });
      } finally {
        await context.close();
      }
    }
    console.log(`H16 block ${block + 1}/${blocks} checked`);
  }
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
