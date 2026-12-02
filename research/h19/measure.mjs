import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { availableParallelism, cpus, platform, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { blocks, gates, modes, samples, seed, shuffled, sizes, smokeSizes, warmups, workloads } from './src/model.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => args.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback;
const smoke = args.includes('--smoke');
const tag = option('tag', smoke ? 'smoke' : 'h19');
if (!/^[a-z0-9-]+$/u.test(tag)) throw new Error('Invalid run tag');
const destination = join(root, 'artifacts', tag);
const channel = option('browser', 'msedge');
const countBlocks = smoke ? 1 : blocks;
const countSamples = smoke ? 1 : samples;
const countWarmups = smoke ? 1 : warmups;
const matrix = smoke ? smokeSizes : sizes;
const orderSeed = 20261202;
const browserArgs = ['--enable-precise-memory-info'];
const hash = data => createHash('sha256').update(data).digest('hex');
const buildBytes = await readFile(join(root, 'dist', 'build.json'));
const build = JSON.parse(buildBytes);
for (const [file, { sha256 }] of Object.entries(build.files)) {
  if (hash(await readFile(join(root, 'dist', file))) !== sha256) throw new Error('Unexpected artifact ' + file);
}
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(destination);
const record = row => appendFile(join(destination, 'trials.ndjson'), JSON.stringify(row) + '\n');

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cache-Control': 'no-store',
};
const server = createServer(async (req, res) => {
  const file = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
  if (!Object.hasOwn(build.files, file)) {
    res.writeHead(404, headers).end();
    return;
  }
  try {
    const data = await readFile(join(root, 'dist', file));
    res.writeHead(200, {
      ...headers, 'Content-Type': file.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
    }).end(data);
  } catch {
    res.writeHead(500, headers).end();
  }
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const url = `http://127.0.0.1:${server.address().port}/index.html`;

async function evaluate(page, callback, input) {
  let timer;
  try {
    return await Promise.race([
      page.evaluate(callback, input),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('H19 page operation timed out')), 60_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function runCase(browser, mode, size, passes, block, order) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error));
  try {
    await page.goto(url);
    const preparation = await evaluate(page, ([mode, size]) => globalThis.h19.prepare(mode, size), [mode, size]);
    await record({ phase: 'allocation', block, size, order, mode, ...preparation });
    const check = async (phase, job, sample) => {
      const measurement = await evaluate(page, job => globalThis.h19.run(job), job);
      await record({ phase, block, size, order, mode, sample, ...job, ...measurement });
    };
    for (const [sample, job] of gates(size + 1).entries()) await check('gate', job, sample);
    for (const phase of ['warmup', 'measurement']) {
      const repetitions = phase === 'warmup' ? countWarmups : countSamples;
      for (let sample = 0; sample < repetitions; sample++) {
        const order = shuffled(workloads, orderSeed + block * 123 + size * 13 + sample + (phase === 'warmup' ? 77 : 0));
        for (const workload of order) await check(phase, { workload, count: size, passes, seed }, sample);
      }
    }
    if (errors.length) throw new AggregateError(errors, 'H19 browser reported a runtime exception');
  } finally {
    await page.close();
  }
}

let browser;
try {
  browser = await chromium.launch({ channel, headless: true, args: browserArgs });
  const environment = {
    capturedAt: new Date().toISOString(),
    node: process.version, v8: process.versions.v8,
    os: { platform: platform(), release: release(), architecture: process.arch, cpu: cpus()[0]?.model, logicalCpus: availableParallelism(), totalBytes: totalmem() },
    browser: { channel, version: browser.version(), headless: true, args: browserArgs },
    isolationHeaders: headers, buildSha256: hash(buildBytes),
    plan: { smoke, countBlocks, countSamples, countWarmups, matrix, workloads, modes, seed, orderSeed },
  };
  await writeFile(join(destination, 'environment.json'), JSON.stringify(environment, null, 2) + '\n');
  await writeFile(join(destination, 'build.json'), buildBytes);
  for (let block = 1; block <= countBlocks; block++) {
    for (const [size, passes] of shuffled(matrix, orderSeed + block * 651)) {
      const order = shuffled(modes, orderSeed + block * 117 + size);
      for (const [ordinal, mode] of order.entries()) await runCase(browser, mode, size, passes, block, ordinal);
      console.log(`H19 block ${block}/${countBlocks}, N=${size}, passes=${passes}: all four modes verified`);
    }
  }
} finally {
  try {
    await browser?.close();
  } finally {
    server.close();
  }
}
