import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build, version as esbuildVersion } from 'esbuild';
import { chromium, firefox } from 'playwright';
import { mainScenarios } from './campaign.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({
  options: {
    smoke: { type: 'boolean' }, pilot: { type: 'boolean' }, main: { type: 'boolean' }, fixed: { type: 'boolean' },
    input: { type: 'boolean' },
    browser: { type: 'string', default: 'edge' },
    executable: { type: 'string' }, 'power-preference': { type: 'string', default: 'high-performance' },
    wasm: { type: 'string' }, cases: { type: 'string' },
  },
});
const modes = ['smoke', 'pilot', 'main', 'fixed', 'input'].filter(mode => values[mode]);
if (modes.length !== 1 || !['edge', 'firefox'].includes(values.browser) ||
  !['high-performance', 'low-power'].includes(values['power-preference'])) throw new RangeError('Invalid H32 arguments');
const [mode] = modes;
const cases = values.cases?.split(',') ?? (mode === 'pilot' ? ['mixed-32-4', 'h24-seam-brick8'] : null);
if (cases?.some(id => !mainScenarios.some(scenario => scenario.id === id))) throw new RangeError('Unknown H32 scenario');
const blocks = ['main', 'fixed', 'input'].includes(mode) ? 7 : 1;
const repeats = blocks === 7 ? 4 : 1;
const outBase = path.join(root, 'artifacts/research/h32');
mkdirSync(outBase, { recursive: true });
const out = mkdtempSync(path.join(outBase, `browser-${mode}-`));
const json = (file, value) => writeFileSync(path.join(out, file), JSON.stringify(value, null, 2) + '\n');
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const outputFile = path.join(out, 'page.js');
const baselineModule = path.resolve(root, 'packages/voxel-core/src/voxel-greedy.ts');
const wasmShipped = new Map();
let wasmProvenance = null;
if (values.wasm) {
  const input = realpathSync(values.wasm);
  const build = JSON.parse(readFileSync(path.join(input, 'build.json'), 'utf8'));
  const expectedWasm = '4277b3ae8422656f0622c30b4671c70a03b72a86a0da2f67d772c2957ea853cc';
  const expectedScript = '6cc2384f7b823d48ef7f07a79ee2543dc12fbc197b81bde26ea3fe145da4315d';
  const binary = path.join(input, 'v05_bg.wasm');
  if (hash(binary) !== expectedWasm || build.wasmSha256 !== expectedWasm || !build.rustFlags?.includes('-simd128') ||
    hash(path.join(input, 'v05.js')) !== expectedScript) {
    throw new Error('Wasm artifact differs from frozen H23 scalar V05');
  }
  const local = path.join(out, 'scalar');
  mkdirSync(local);
  for (const [file, type] of [['v05.js', 'text/javascript'], ['v05_bg.wasm', 'application/wasm']]) {
    const target = path.join(local, file);
    copyFileSync(path.join(input, file), target);
    wasmShipped.set(`/scalar/${file}`, { target, type });
  }
  wasmProvenance = { input, build, wasmSha256: expectedWasm, scriptSha256: hash(path.join(local, 'v05.js')),
    rustSourceSha256: hash(path.join(root, 'research/v05/rust/src/lib.rs')) };
}
const browser = values.browser === 'edge' ? chromium : firefox;
const args = values.browser === 'edge' ? ['--enable-unsafe-webgpu'] : [];
const bundled = await build({
  absWorkingDir: root, entryPoints: ['research/h32/browser-page.mjs'], outfile: outputFile,
  bundle: true, sourcemap: 'external', platform: 'browser', format: 'esm', target: 'es2022', metafile: true,
  alias: { '@voxkera/voxel-core': baselineModule },
});
const sourceInputs = Object.keys(bundled.metafile.inputs).sort().map(input => {
  const resolved = realpathSync(path.resolve(root, input));
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Outside worktree: ${resolved}`);
  return { input, resolved, sha256: hash(resolved) };
});
json('build.json', {
  revision, treeStatus: git('status', '--short'),
  lockfileSha256: hash(path.join(root, 'package-lock.json')),
  baselineModule, sourceInputs, esbuildVersion, bundleSha256: hash(outputFile), sourceMapSha256: hash(outputFile + '.map'), wasmProvenance,
});
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cache-Control': 'no-store',
};
const server = createServer((request, response) => {
  if (request.url === '/') {
    response.writeHead(200, { ...headers, 'Content-Type': 'text/html' });
    response.end('<!doctype html><meta charset="utf-8"><title>H32</title><script type="module" src="/page.js"></script>');
  } else if (request.url === '/page.js') {
    response.writeHead(200, { ...headers, 'Content-Type': 'text/javascript' });
    response.end(readFileSync(outputFile));
  } else if (wasmShipped.has(request.url)) {
    const { target, type } = wasmShipped.get(request.url);
    response.writeHead(200, { ...headers, 'Content-Type': type });
    response.end(readFileSync(target));
  } else {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});

const config = { width: 384, height: 256, powerPreference: values['power-preference'], mode, cases, blocks, repeats,
  timestamp: mode === 'fixed', wasm: Boolean(values.wasm) };
json('config.json', { ...config, browser: values.browser, headless: true, args, executable: values.executable ?? null });
let instance;
const browserMessages = [];
async function collectInput(page, config) {
  const environment = await page.evaluate(config => window.h32.openInput(config), config);
  const rows = [];
  try {
    for (const id of ['mixed-32-4', 'mixed-32-4-render-load']) {
      for (let trial = 0; trial <= repeats; trial++) {
        const order = (config.block + trial) % 2 ? ['unit-ts', 'gpu-resident'] : ['gpu-resident', 'unit-ts'];
        for (const variant of order) {
          await page.evaluate(request => window.h32.armInput(request), { id, variant, block: config.block, trial });
          await page.keyboard.press('KeyD');
          const row = await page.evaluate(() => window.h32.inputResult());
          if (trial > 0) rows.push(row);
        }
      }
    }
    return { status: 'completed', rows, environment };
  } finally {
    await page.evaluate(() => window.h32.closeInput());
  }
}
try {
  instance = await browser.launch({
    headless: true, args, ...(values.executable && { executablePath: values.executable }),
    ...(values.browser === 'edge' && !values.executable && { channel: 'msedge' }),
  });
  const env = {
    node: process.version, browser: values.browser, browserVersion: instance.version(), cpu: os.cpus()[0].model,
    os: os.version(), logicalCpus: os.cpus().length, availableParallelism: os.availableParallelism(), totalMemory: os.totalmem(),
  };
  if (values.browser === 'edge') {
    const cdp = await instance.newBrowserCDPSession();
    const { gpu } = await cdp.send('SystemInfo.getInfo');
    env.gpuDevices = gpu.devices;
    await cdp.detach();
  }
  try { env.powerPlan = execFileSync('powercfg.exe', ['/GETACTIVESCHEME'], { encoding: 'utf8' }).trim(); }
  catch { env.powerPlan = null; }
  json('environment.json', env);
  const outcomes = [];
  for (let block = 1; block <= blocks; block++) {
    const page = await instance.newPage({ viewport: { width: config.width, height: config.height }, deviceScaleFactor: 1 });
    page.on('console', message => { if (['error', 'warning'].includes(message.type())) browserMessages.push(message.text()); });
    page.on('pageerror', error => browserMessages.push(error.message));
    try {
      await page.goto(`http://127.0.0.1:${server.address().port}`);
      await page.waitForFunction(() => Boolean(window.h32), null, { timeout: 5000 });
      const outcome = mode === 'input' ? await collectInput(page, { ...config, block }) : await page.evaluate(async config => {
        let timer;
        try {
          return await Promise.race([
            window.h32[config.mode === 'smoke' ? 'smoke' : 'campaign'](config),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('H32 browser block deadline')), config.mode === 'smoke' ? 35000 : 120000);
            }),
          ]);
        } finally { clearTimeout(timer); }
      }, { ...config, block });
      if (mode === 'smoke') {
        json('summary.json', outcome);
      } else {
        const { rows, ...record } = outcome;
        const failed = rows.filter(row => row.outcome === 'failed').length;
        const unsupported = rows.filter(row => row.outcome === 'unsupported').length;
        outcomes.push({ ...record, block, failed, unsupported, rows: rows.length });
        json('blocks.json', outcomes);
        if (rows.length) appendFileSync(path.join(out, 'trials.ndjson'), rows.map(row => JSON.stringify({
          revision, environmentId: `${path.basename(out)}/${block}`, ...row,
        })).join('\n') + '\n');
        if (failed) process.exitCode = 1;
      }
      console.log(`${outcome.status}; block ${block}/${blocks}; records ${outcome.rows?.length ?? 0}; ${out}`);
    } finally {
      await page.close();
    }
  }
} catch (error) {
  json('failure.json', { message: error.message, name: error.name, browserMessages });
  console.error(`${error.message}\nH32 evidence: ${out}`);
  process.exitCode = 1;
} finally {
  json('browser-messages.json', browserMessages);
  await instance?.close();
  server.close();
}
