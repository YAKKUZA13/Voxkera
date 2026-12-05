import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { plan } from './design.mjs';
import { validate } from './checks.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h12');
const channel = option('browser', 'msedge');
assert.match(tag, /^[a-z0-9-]+$/u);
const design = plan(smoke);
const sha = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(root, 'dist', 'build.json'));
const build = JSON.parse(buildBytes);
const assets = new Map(await Promise.all(Object.entries(build.files).map(async ([name, info]) => {
  const data = await readFile(join(root, 'dist', name));
  assert.equal(sha(data), info.sha256, name);
  return ['/' + name, data];
})));
const output = join(root, 'artifacts', tag);
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(output);
await writeFile(join(output, 'build.json'), buildBytes);
const record = row => appendFile(join(output, 'trials.ndjson'), JSON.stringify(row) + '\n');

const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cache-Control': 'no-store' };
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
const url = 'http://127.0.0.1:' + server.address().port + '/index.html';

function timeout(operation, label) {
  let timer;
  return Promise.race([operation, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Watchdog: ' + label)), 45000);
  })]).finally(() => clearTimeout(timer));
}

async function memory(browser) {
  const session = await browser.newBrowserCDPSession();
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const helper = join(root, '..', 'h01', 'consumer', 'chrome_memory.py');
    if (platform() !== 'win32') return { status: 'unsupported', reason: 'Windows private bytes probe' };
    const sampled = spawnSync('python', [helper], { input: JSON.stringify(processInfo.map(p => p.id)) + '\n', encoding: 'utf8' });
    if (sampled.status !== 0) return { status: 'error', reason: String(sampled.stderr || sampled.error) };
    const counters = JSON.parse(sampled.stdout);
    return { status: counters.every(row => Number.isSafeInteger(row.privateBytes)) ? 'ok' : 'partial', counters, processInfo };
  } finally {
    await session.detach();
  }
}

const cache = new Map();
async function trial(browser, input, phase) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = [];
    let active = 0;
    let peak = 0;
    page.on('pageerror', error => errors.push(error.message));
    page.on('worker', worker => {
      peak = Math.max(peak, ++active);
      worker.once('close', () => { active--; });
    });
    const response = await page.goto(url);
    assert.ok(response?.ok());
    assert.ok(await page.evaluate(() => crossOriginIsolated));
    const idle = input.memoryProbe ? await memory(browser) : null;
    const data = await timeout(page.evaluate(config => globalThis.h12.experiment(config), input), JSON.stringify(input));
    const loaded = input.memoryProbe ? await memory(browser) : null;
    if (input.memoryProbe) await page.evaluate(() => globalThis.h12.closeMemoryProbe());
    validate(data, input, cache);
    assert.deepEqual(errors, []);
    if (input.mode === 'worker-shards') assert.equal(peak, input.lanes);
    if (input.mode === 'arv-shared') assert.ok(peak >= input.lanes);
    if (input.mode === 'sequential') assert.equal(peak, 0);
    await record({ phase, input, data, workerPeak: peak, memory: input.memoryProbe ? { idle, loaded } : null });
  } finally {
    await context.close();
  }
}

async function runGroups() {
  const browser = await chromium.launch({ channel, headless: true });
  try {
    const sources = ['build.mjs', 'measure.mjs', 'design.mjs', 'checks.mjs', 'package.json', 'package-lock.json', 'tsconfig.json',
      ...(await readdir(join(root, 'src'))).map(name => 'src/' + name)];
    const sourceSha256 = Object.fromEntries(await Promise.all(sources.sort().map(async name => [name, sha(await readFile(join(root, name)))])));
    const packageLock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
    await writeFile(join(output, 'environment.json'), JSON.stringify({
      experiment: 'H12', timestamp: new Date().toISOString(), smoke, node: process.version,
      browser: { version: browser.version(), channel, headless: true },
      packages: Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(
        name => [name, packageLock.packages['node_modules/' + name].version])),
      os: platform() + ' ' + release(), cpu: cpus()[0]?.model.trim(), logicalCpus: cpus().length, memoryBytes: totalmem(),
      buildSha256: sha(buildBytes), sourceSha256, design,
    }, null, 2) + '\n');
    for (const input of design.gates) await trial(browser, input, 'gate');
    for (const cases of design.measured) {
      for (const input of cases) await trial(browser, input, 'timed');
      console.log('H12 measured block ' + (cases[0].repeat + 1) + '/' + design.measured.length);
    }
  } finally {
    await browser.close();
  }
}

try {
  await runGroups();
  for (const input of design.memory) {
    const browser = await chromium.launch({ channel, headless: true });
    try {
      await trial(browser, input, 'memory');
    } finally {
      await browser.close();
    }
  }
  console.log('H12 validated the full candidate payload and exact hits.');
} finally {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
