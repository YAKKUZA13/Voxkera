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
const tag = option('tag', smoke ? 'smoke' : 'h14');
const browserChannel = option('browser', 'msedge');
const blocks = Number(option('blocks', smoke ? 1 : 7));
const count = smoke ? 128 : 2048;
const sizes = smoke ? [4] : [4, 64];
const laneCounts = [1, 4];
const counterLanes = smoke ? [1, 4] : [1, 2, 4, 8];
const counterAmount = smoke ? 16000 : 100000;
const counterParallel = smoke ? 1 : 3;
const counterModes = ['shared', 'sharded', 'local'];
const queueModes = ['transfer', 'sab', 'arv'];
const scenarios = [
  { workload: 'steady', burstEvery: 0, burstGapMs: 0, workMs: 0 },
  { workload: 'bursts', burstEvery: 32, burstGapMs: 0.3, workMs: 0 },
  { workload: 'slow', burstEvery: 0, burstGapMs: 0, workMs: 0.025 },
];
assert.ok(/^[a-z0-9-]+$/u.test(tag) && Number.isInteger(blocks) && blocks >= 1);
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
  const file = assets.get(path);
  if (!file) return response.writeHead(path === '/favicon.ico' ? 204 : 404, headers).end();
  response.writeHead(200, {
    ...headers, 'Content-Type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  }).end(file);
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
    const response = await page.goto(url);
    assert.ok(response?.ok());
    assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
    assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
    const call = (name, ...args) =>
      timed(page.evaluate(({ name, args }) => globalThis.h14[name](...args), { name, args }), name);
    await operation(call, () => peak);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const cases = sizes.flatMap(capacity => scenarios.map(scenario => ({ capacity, count, ...scenario })));
const queueOrder = Array.from({ length: blocks }, (_, block) => shuffled(
  queueModes.flatMap(mode => laneCounts.map(lanes => ({ mode, lanes }))), 20261202 + block * 131,
).map(group => ({ ...group, cases: shuffled(cases, 1459 + block * 83 + group.lanes) })));
const counterCases = counterLanes.flatMap(lanes => counterModes.map(mode => ({ mode, lanes, amount: counterAmount })));
const counterOrder = Array.from({ length: blocks }, (_, block) =>
  shuffled(Array.from({ length: counterParallel }, () => counterCases).flat(), 8471 + block * 59));

let browser;
try {
  browser = await chromium.launch({ channel: browserChannel, headless: true });
  const session = await browser.newBrowserCDPSession();
  const version = await session.send('Browser.getVersion');
  await session.detach();
  const sources = ['build.mjs', 'measure.mjs', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json',
    ...(await readdir(join(root, 'src'))).map(name => `src/${name}`)];
  const sourceSha256 = Object.fromEntries(await Promise.all(sources.sort().map(async name => [name, digest(await readFile(join(root, name)))])));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  const packages = Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(name =>
    [name, lock.packages[`node_modules/${name}`].version]));
  const env = {
    experiment: 'H14', timestamp: new Date().toISOString(), node: process.version,
    os: `${platform()} ${release()} ${process.arch}`, cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length, memoryBytes: totalmem(), browser: { channel: browserChannel, version: browser.version(), product: version.product, headless: true },
    packages, sourceSha256, buildSha256: digest(buildBytes), samplesEvery: 8, queueModes, counterModes, sizes, laneCounts,
    scenarios, cases, queueOrder, counterLanes, counterParallel, counterAmount, counterOrder, blocks, smoke,
  };
  await writeFile(join(output, 'environment.json'), JSON.stringify(env, null, 2) + '\n');
  for (const mode of queueModes) {
    await withPage(browser, async call => {
      await call('open', mode, 1);
      const gate = await call('gates');
      await record({ phase: 'gate', mode, ...gate });
      await call('close');
    });
    console.log(`H14 close gates passed: ${mode}`);
  }
  for (const [block, items] of queueOrder.entries()) {
    for (const { mode, lanes, cases } of items) {
      await withPage(browser, async (call, workerPeak) => {
        const openMs = await call('open', mode, lanes);
        await call('flow', { lanes, ...scenarios[0], capacity: 4, count: 256 });
        for (const item of cases) {
          const values = await call('flow', { lanes, ...item });
          await record({ phase: 'queue', mode, lanes, block, openMs, workerPeak: workerPeak(), ...item, ...values });
        }
        await call('close');
      });
    }
    await withPage(browser, async call => {
      await call('open', 'counter', Math.max(...counterLanes));
      for (const cfg of counterCases) await call('counter', { ...cfg, amount: 8000 });
      for (const cfg of counterOrder[block]) {
        await record({ phase: 'counter', block, ...cfg, ...await call('counter', cfg) });
      }
      await call('close');
    });
    console.log(`H14 block ${block + 1}/${blocks} checked`);
  }
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
