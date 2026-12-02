import assert from 'node:assert/strict';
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
const tag = option('tag', smoke ? 'smoke' : 'h10');
const channel = option('browser', 'msedge');
const blocks = Number(option('blocks', smoke ? 1 : 7));
const samples = smoke ? 3 : 32;
const warmup = smoke ? 2 : 12;
const sizes = smoke ? [0, 128, 4096] : [0, 128, 8192, 65536];
const laneCounts = smoke ? [1, 2] : [1, 4];
const roundsList = [1, 24];
const modes = ['sab', 'padded', 'arv'];
assert.ok(/^[a-z0-9-]+$/u.test(tag) && Number.isInteger(blocks) && blocks >= 1);
const configurations = sizes.flatMap(size => (size ? roundsList : [1]).map(rounds => ({ size, rounds })));
const digest = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(root, 'dist', 'build.json'));
const build = JSON.parse(buildBytes);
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
    const pageLoadMs = performance.now() - loadStart;
    assert.ok(response?.ok());
    assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
    assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
    const call = (name, ...args) =>
      timed(page.evaluate(({ name, args }) => globalThis.h10[name](...args), { name, args }), name);
    await operation(call, () => peak, pageLoadMs);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const groups = modes.flatMap(mode => laneCounts.map(lanes => ({ mode, lanes })));
const order = Array.from({ length: blocks }, (_, block) => shuffled(groups, 20261202 + block * 149)
  .map(({ mode, lanes }) => ({ mode, lanes, cases: shuffled(configurations, 7907 + block * 67 + lanes) })));

let browser;
try {
  browser = await chromium.launch({ channel, headless: true });
  const session = await browser.newBrowserCDPSession();
  const version = await session.send('Browser.getVersion');
  await session.detach();
  const files = ['index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.sab.json', 'tsconfig.arv.json',
    'build.mjs', 'arv-build.mjs', 'cases.mjs', 'measure.mjs', ...(await readdir(join(root, 'src'))).map(name => `src/${name}`)];
  const sourceSha256 = Object.fromEntries(await Promise.all(files.sort().map(async name => [name, digest(await readFile(join(root, name)))])));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const packages = Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(name =>
    [name, lock.packages[`node_modules/${name}`].version]));
  const env = {
    experiment: 'H10', timestamp: new Date().toISOString(), node: process.version,
    os: `${platform()} ${release()} ${process.arch}`, cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length, memoryBytes: totalmem(), browser: { channel, version: browser.version(), product: version.product, headless: true },
    packages, sourceSha256, buildSha256: digest(buildBytes), modes, laneCounts, configurations, order, blocks, samples, warmup, smoke,
  };
  await writeFile(join(output, 'environment.json'), JSON.stringify(env, null, 2) + '\n');
  await withPage(browser, async call => {
    for (const item of build.mutations) {
      let outcome;
      if (item.plain.length) outcome = { status: 'typescript' };
      else if (item.extra.length) outcome = { status: 'arv-checker' };
      else {
        const observed = await call('mutation', item.file, item.mode);
        const status = observed.error ? 'runtime-error' : observed.value === item.expected ?
          (item.control ? 'ok' : 'survived') : 'wrong-output';
        outcome = { status, ...observed };
      }
      if (item.control) assert.equal(outcome.status, 'ok', item.id);
      if (item.id === 'off-by-one' && item.mode === 'arv' && outcome.status === 'runtime-error') {
        assert.equal(outcome.error.name, 'RangeError');
      }
      await record({ phase: 'case', id: item.id, mode: item.mode, ...outcome });
    }
  });
  console.log(`H10 diagnostics: ${build.mutations.length} cases checked`);
  for (const [block, items] of order.entries()) {
    for (const { mode, lanes, cases } of items) {
      await withPage(browser, async (call, workerPeak, pageLoadMs) => {
        const cold = await call('open', mode, lanes);
        await record({ phase: 'open', mode, lanes, block, pageLoadMs, ...cold });
        for (const { size, rounds } of cases) {
          const seed = 41 + block * 27;
          const values = await call('measure', { size, seed, lanes, rounds, warmup, samples });
          await record({ phase: 'trial', mode, lanes, block, size, rounds, seed, workerPeak: workerPeak(), ...values });
        }
        await call('close');
      });
    }
    console.log(`H10 block ${block + 1}/${blocks} checked`);
  }
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
