import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, platform, release, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const watchMs = 45_000;
const smoke = process.argv.includes('--smoke');
const repeats = smoke ? 1 : 7;
const tag = process.argv.find(arg => arg.startsWith('--tag='))?.slice(6) ?? 'h01';
if (!/^[a-z0-9-]+$/u.test(tag)) throw new Error('Tag must contain lowercase ASCII letters, numbers, or hyphens');
const destination = resolve(root, 'artifacts', tag);
await mkdir(resolve(root, 'artifacts'), { recursive: true });
await mkdir(destination);

const sample = (fixture, side, count) => ({ fixture, side, count, seed: 42 });
const matrix = smoke ? [sample('wall', 16, 3), sample('mixed', 16, 3)] : [
  ...[16, 32, 64].flatMap(side => [1, 4, 8, 16].map(count => sample('wall', side, count))),
  ...[1, 4, 16].map(count => sample('mixed', 16, count)),
  ...[1, 4].map(count => sample('mixed', 32, count)),
  ...[1, 4, 8, 16].map(count => sample('solid', 32, count)),
];
const gates = [sample('empty', 16, 1), sample('wall', 16, 7), sample('solid', 64, 1)];
const coldSample = sample('wall', 16, 1);
const warmups = [sample('wall', 32, 8), sample('wall', 32, 8), sample('mixed', 16, 8)];
const modes = [
  { backend: 'seq', workers: 0 },
  ...['native', 'arv'].flatMap(backend => (smoke ? [2] : [1, 2, 4, 8]).map(workers => ({ backend, workers }))),
];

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
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Browser operation timed out')), watchMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const record = row => appendFile(resolve(destination, 'trials.ndjson'), `${JSON.stringify(row)}\n`);
const server = await preview({ root, preview: { host: '127.0.0.1', port: 0 } });
let browser;
let failures = 0;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const address = server.httpServer.address();
  const url = `http://127.0.0.1:${address.port}`;
  const lock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'));
  const hash = createHash('sha256');
  for (const path of ['index.html', 'measure.mjs', 'package-lock.json', 'src/native-worker.ts', 'src/page.ts', 'src/work.ts', 'tsconfig.json', 'vite.config.mjs']) {
    hash.update(path).update(await readFile(resolve(root, path)));
  }
  const environment = {
    git: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    standSha256: hash.digest('hex'),
    node: process.version,
    browser: browser.version(),
    browserMode: 'Chrome headless',
    os: `${platform()} ${release()} ${process.arch}`,
    cpu: cpus()[0]?.model.trim(),
    logicalCpus: cpus().length,
    memoryBytes: totalmem(),
    packages: Object.fromEntries(['@arv/threads', '@arv/threads-check', '@voxkera/voxel-core', '@voxkera/engine-recipe', 'typescript', 'vite', 'playwright'].map(name => {
      const { version, integrity } = lock.packages[`node_modules/${name}`];
      return [name, { version, integrity }];
    })),
    smoke, repeats, matrix, gates, modes, coldSample, warmups, watchMs,
  };
  await writeFile(resolve(destination, 'environment.json'), `${JSON.stringify(environment, null, 2)}\n`);
  for (let repetition = 1; repetition <= repeats; repetition++) {
    for (const mode of shuffled(modes, 20261129 + repetition)) {
      const context = await browser.newContext();
      const page = await context.newPage();
      const base = { repetition, ...mode };
      let seen = 0;
      page.on('worker', () => { seen++; });
      try {
        const response = await page.goto(url);
        const isolated = await evaluate(page, () => globalThis.crossOriginIsolated && typeof SharedArrayBuffer === 'function');
        if (!isolated || response?.headers()['cross-origin-embedder-policy'] !== 'require-corp' || response?.headers()['cross-origin-opener-policy'] !== 'same-origin') {
          throw new Error('Expected cross-origin isolation and COOP/COEP');
        }
        const read = current => evaluate(page, input => globalThis.h01.measure(input), current);
        const readyMs = await evaluate(page, input => globalThis.h01.open(input.backend, input.workers), mode);
        const first = await read(coldSample);
        await record({ ...base, phase: 'cold', sample: coldSample, readyMs, isolated, seen, ...first });
        for (const current of warmups) await read(current);
        if (repetition === 1) {
          for (const current of gates) {
            const checked = await read(current);
            await record({ ...base, phase: 'gate', sample: current, seen, ...checked });
          }
        }
        for (const current of shuffled(matrix, 20261155 + repetition)) {
          const result = await read(current);
          const live = page.workers().length;
          // ARV's initial pool can grow automatically. The number of dispatched
          // compute jobs stays bounded by mode.workers, even if a new worker starts.
          const validPool = mode.backend === 'arv' ? live >= mode.workers : live === mode.workers;
          if (!validPool || live !== seen) throw new Error(`Unexpected pool: initial ${mode.workers}, ${live} live/${seen} started`);
          await record({ ...base, phase: 'steady', sample: current, live, seen, ...result });
        }
        await evaluate(page, () => globalThis.h01.close());
        console.log(`${repetition}/${repeats} ${mode.backend}-${mode.workers} PASS`);
      } catch (error) {
        failures++;
        await record({ ...base, phase: 'error', seen, error: String(error) });
        console.error(`${repetition}/${repeats} ${mode.backend}-${mode.workers} ${error}`);
      } finally {
        await context.close();
      }
    }
  }
} finally {
  await browser?.close();
  await new Promise((resolveClose, reject) => server.httpServer.close(error => error ? reject(error) : resolveClose()));
}
if (failures) process.exitCode = 1;
