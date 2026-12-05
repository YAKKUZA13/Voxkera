import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { cpus, platform, release, totalmem } from 'node:os';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('.', import.meta.url));
const h10 = fileURLToPath(new URL('../h10/', import.meta.url));
const { chromium } = createRequire(new URL('../h10/package.json', import.meta.url))('playwright');
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith('--' + name + '='))?.split('=')[1] ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h18');
const channel = option('browser', 'msedge');
const blocks = Number(option('blocks', smoke ? 1 : 7));
const warmup = smoke ? 2 : 12;
const samples = smoke ? 3 : 32;
assert.ok(/^[a-z0-9-]+$/u.test(tag) && Number.isInteger(blocks) && blocks >= 1);
const sizes = smoke ? [0, 128, 8192] : [0, 128, 8192, 65536];
const cases = sizes.flatMap(size => (size ? [1, 24] : [1]).map(rounds => ({ size, rounds })));
const groups = [
  { mode: 'ts', lanes: 1 }, { mode: 'sab', lanes: 1 }, { mode: 'sab', lanes: 4 },
  { mode: 'arv', lanes: 1 }, { mode: 'arv', lanes: 4 }, { mode: 'wasm', lanes: 1 },
  { mode: 'rayon', lanes: 1 }, { mode: 'rayon', lanes: 4 },
];
const digest = data => createHash('sha256').update(data).digest('hex');
const describe = data => ({ sha256: digest(data), bytes: data.length, gzipBytes: gzipSync(data).length });
const assets = new Map();
const add = (name, body) => assets.set('/' + name, Buffer.from(body));
const sourceNames = [
  'measure.mjs', 'build-wasm.ps1', 'build-wasm.sh', 'rust/Cargo.toml', 'rust/Cargo.lock', 'rust/src/lib.rs',
  'src/ts.ts', 'src/rayon-worker.mjs', 'src/wasm.mjs', 'src/page.mjs', 'toolchain-probes.json',
];
const sourceSha256 = Object.fromEntries(await Promise.all(sourceNames.map(async name =>
  [name, digest(await readFile(join(root, name)))])));
const h10BuildBytes = await readFile(join(h10, 'dist', 'build.json'));
const h10Build = JSON.parse(h10BuildBytes);
for (const [file, info] of Object.entries(h10Build.files)) {
  if (!file.startsWith('runtime/') && !file.startsWith('src/')) continue;
  const data = await readFile(join(h10, 'dist', file));
  assert.equal(digest(data), info.sha256, file);
  add(file, data);
}
add('h18/ts.js', stripTypeScriptTypes(await readFile(join(root, 'src', 'ts.ts'), 'utf8')));
for (const module of ['page', 'wasm', 'rayon-worker']) {
  add('h18/' + module + '.mjs', await readFile(join(root, 'src', module + '.mjs')));
}
add('h18.html', '<!doctype html><meta charset="utf-8"><title>H18</title><script type="module" src="/h18/page.mjs"></script>');
const outWasm = join(root, 'artifacts', 'wasm');
for (const name of ['wasm', 'rayon']) {
  const path = join(outWasm, name);
  for (const file of (await readdir(path, { recursive: true, withFileTypes: true }))
    .filter(item => item.isFile() && /\.(?:wasm|js)$/u.test(item.name))) {
    const full = join(file.parentPath, file.name);
    add('wasm/' + name + '/' + relative(path, full).replaceAll('\\', '/'), await readFile(full));
  }
  assert.ok(assets.has('/wasm/' + name + '/h18_bg.wasm'));
}
const build = {
  h10BuildSha256: digest(h10BuildBytes),
  arvLowering: h10Build.arvLowering,
  rust: await readFile(join(outWasm, 'versions.txt'), 'utf8'),
  toolchainProbes: JSON.parse(await readFile(join(root, 'toolchain-probes.json'), 'utf8')),
  sourceSha256,
  files: Object.fromEntries([...assets].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, data]) => [name, describe(data)])),
};
const json = value => JSON.stringify(value, null, 2) + '\n';
const buildBytes = json(build);
const output = join(root, 'artifacts', tag);
await mkdir(output);
await writeFile(join(output, 'build.json'), buildBytes);
const lock = JSON.parse(await readFile(join(h10, 'package-lock.json'), 'utf8'));
const packages = Object.fromEntries(['@arv/threads', '@arv/threads-check', 'typescript', 'playwright'].map(name =>
  [name, lock.packages['node_modules/' + name].version]));

const isolatedHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};
const contentType = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
};
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  const isolated = path !== '/plain.html';
  const file = isolated ? path : '/h18.html';
  const data = assets.get(file);
  const headers = { 'Cache-Control': 'no-store', ...(isolated ? isolatedHeaders : {}) };
  if (!data) return response.writeHead(path === '/favicon.ico' ? 204 : 404, headers).end();
  response.writeHead(200, { ...headers, 'Content-Type': contentType[extname(file)] }).end(data);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const origin = 'http://127.0.0.1:' + server.address().port;

function shuffled(input, seed) {
  const order = input.slice();
  let state = seed | 0;
  for (let index = order.length - 1; index > 0; index--) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const next = (state >>> 0) % (index + 1);
    [order[index], order[next]] = [order[next], order[index]];
  }
  return order;
}

async function timed(promise, name) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Watchdog: ' + name)), 45000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function withPage(browser, operation, isolated = true) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const faults = [];
    let active = 0;
    let peak = 0;
    page.on('worker', worker => {
      peak = Math.max(peak, ++active);
      worker.once('close', () => { active--; });
    });
    page.on('pageerror', fault => faults.push(fault.message));
    page.on('console', message => { if (message.type() === 'error') faults.push(message.text()); });
    const began = performance.now();
    const response = await page.goto(origin + (isolated ? '/h18.html' : '/plain.html'));
    const pageLoadMs = performance.now() - began;
    assert.ok(response?.ok());
    const headers = Object.fromEntries(Object.keys(isolatedHeaders).map(key =>
      [key.toLowerCase(), response.headers()[key.toLowerCase()] ?? null]));
    for (const [key, value] of Object.entries(isolatedHeaders)) {
      assert.equal(headers[key.toLowerCase()], isolated ? value : null);
    }
    const call = (name, ...args) =>
      timed(page.evaluate(({ name, args }) => globalThis.h18[name](...args), { name, args }), name);
    const result = await operation({ page, call, headers, pageLoadMs, peak: () => peak });
    assert.deepEqual(faults, []);
    return result;
  } finally {
    await context.close();
  }
}

async function probe(browser, isolated) {
  return withPage(browser, async ({ page, headers }) => {
    const observed = await page.evaluate(() => {
      const sab = typeof SharedArrayBuffer === 'function';
      const atomics = typeof Atomics === 'object';
      const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
      let atomicRoundtrip = null;
      if (sab && atomics) {
        const status = new Int32Array(new SharedArrayBuffer(4));
        Atomics.store(status, 0, 18);
        atomicRoundtrip = Atomics.load(status, 0);
      }
      let sharedMemory;
      let posted;
      const ports = new MessageChannel();
      try {
        const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
        sharedMemory = Object.prototype.toString.call(memory.buffer);
        ports.port1.postMessage(memory);
        posted = 'sent';
      } catch (error) {
        posted = error.name;
      } finally {
        ports.port1.close();
        ports.port2.close();
      }
      return {
        isolated: crossOriginIsolated, sab, atomics, atomicRoundtrip, littleEndian,
        sharedMemory, posted, hardwareConcurrency: navigator.hardwareConcurrency,
      };
    });
    assert.equal(observed.isolated, isolated);
    assert.ok(observed.littleEndian);
    if (isolated) {
      assert.equal(observed.atomicRoundtrip, 18);
      assert.equal(observed.posted, 'sent');
    }
    return { headers, ...observed };
  }, isolated);
}

const allCases = groups.flatMap(group => cases.map(config => ({ ...group, ...config })));
const order = Array.from({ length: blocks }, (_, block) => shuffled(allCases, 20261202 + block * 149));
const rows = [];
let browser;
try {
  browser = await chromium.launch({ channel, headless: true });
  const protections = { isolated: await probe(browser, true), plain: await probe(browser, false) };
  const environment = {
    experiment: 'H18', startedAt: new Date().toISOString(), node: process.version,
    os: platform() + ' ' + release() + ' ' + process.arch, cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length, memoryBytes: totalmem(),
    browser: { channel, version: browser.version(), headless: true }, packages, protections,
    buildSha256: digest(buildBytes), groups, cases, blocks, samples, warmup, smoke, order,
  };
  const correctness = [];
  for (const { mode, lanes } of groups) {
    await withPage(browser, async ({ call }) => {
      const cold = await call('open', mode, lanes);
      for (const config of cases) {
        const { first, verifiedValues } = await call('trials', { ...config, seed: 41, lanes, warmup: 0, samples: 0 });
        correctness.push({ mode, lanes, ...config, verifiedValues, snapshotSha256: first.snapshotSha256,
          shared: cold.shared ?? null, poolSize: cold.poolSize ?? null });
      }
      await call('close');
    });
  }
  await writeFile(join(output, 'environment.json'), json({ ...environment, correctness }));
  console.log('H18 verified ' + correctness.length + ' full snapshots before timed runs');
  for (const [block, options] of order.entries()) {
    for (const config of options) {
      const seed = 41 + block * 27;
      await withPage(browser, async ({ call, pageLoadMs, peak }) => {
        const cold = await call('open', config.mode, config.lanes);
        const trial = await call('trials', { ...config, seed, warmup, samples });
        rows.push({ block, ...config, seed, pageLoadMs, pageWorkerPeak: peak(), cold, ...trial });
        await call('close');
      });
    }
    await writeFile(join(output, 'trials.ndjson'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    console.log('H18 completed block ' + (block + 1) + '/' + blocks);
  }
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
