import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { cpus, freemem, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { watched, winProbe } from '../h15/probes.mjs';
import { memoryInfra, workerSessions } from './cdp.mjs';
import { openFirefox } from './firefox.mjs';
import { inspectionBrowser, inspectionRuntime, replaceOnce, runtimeVariant, workloadVariant } from './variants.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const h15 = join(root, '../h15');
const options = Object.fromEntries(process.argv.slice(2).map(argument => argument.slice(2).split(/=(.*)/su).slice(0, 2)));
const require = createRequire(options.playwright ?? join(h15, 'package.json'));
const { chromium } = require('playwright');
const tag = options.tag ?? 'smoke';
const mode = options.mode ?? 'anchor';
const cache = options.cache ?? 'stock';
const seconds = Number(options.seconds ?? 6);
const period = Number(options.period ?? 200);
const count = Number(options.count ?? 128);
const sampleSeconds = Number(options.sample ?? 30);
const snapshots = new Set((options.snapshots ?? (seconds >= 600 ? '0,60,600' : `0,${seconds},gc`)).split(','));
const engine = options.engine ?? 'edge';
assert.match(tag, /^[a-z0-9-]+$/u);
assert.ok(Number.isInteger(seconds) && seconds > 0 && Number.isInteger(period) && period > 0 && 1000 % period === 0);
assert.ok(Number.isInteger(count) && count > 0 && count <= 4096);
assert.ok(Number.isInteger(sampleSeconds) && sampleSeconds > 0);
const anchor = ['anchor', 'numeric', 'repeat', 'unique', 'local'].includes(mode);
assert.ok(anchor || ['wire', 'wire-interned', 'wire-inline', 'native-wire', 'minimal'].includes(mode));
assert.ok(['edge', 'chromium', 'firefox'].includes(engine));
const rounds = seconds * 1000 / period;
const result = join(root, 'artifacts', tag);
const digest = value => createHash('sha256').update(value).digest('hex');
await mkdir(join(root, 'artifacts'), { recursive: true });
await mkdir(result);
const record = row => appendFile(join(result, 'samples.ndjson'), JSON.stringify(row) + '\n');

const build = JSON.parse(await readFile(join(h15, 'dist/build.json'), 'utf8'));
const files = new Map(await Promise.all(Object.entries(build.files).map(async ([name, info]) => {
  const data = await readFile(join(h15, 'dist', name));
  assert.equal(digest(data), info.sha256, name);
  return [name, data];
})));
if (anchor) {
  files.set('src/work.js', Buffer.from(workloadVariant(files.get('src/work.js').toString('utf8'), mode)));
} else {
  files.set('index.html', Buffer.from('<!doctype html><meta charset="utf-8"><script type="module" src="./src/h20-page.mjs"></script>'));
  for (const name of ['page', 'job', 'native']) {
    files.set(`src/h20-${name}.mjs`, await readFile(join(root, 'src', `${name}.mjs`)));
  }
  files.set('runtime/modules.js', Buffer.from(`export default { 'src/h20-job.mjs': () => import('../src/h20-job.mjs') };\n`));
}
if (mode === 'wire-inline') {
  const serializer = files.get('runtime/own.js').toString('utf8');
  files.set('runtime/own.js', Buffer.from(replaceOnce(serializer, 'const interned = $internedHere(v);', 'const interned = 0;')));
}
let runtime = files.get('runtime/runtime.js').toString('utf8');
if (cache !== 'stock') runtime = runtimeVariant(runtime, cache);
const arv = mode !== 'native-wire';
const inspection = options.inspection !== 'off';
if (inspection && arv) {
  runtime = inspectionRuntime(runtime);
  files.set('runtime/browser.js', Buffer.from(inspectionBrowser(files.get('runtime/browser.js').toString('utf8'))));
}
if (inspection && arv && engine === 'firefox') {
  const initialization = `<script>
    globalThis.h20Gate = new Int32Array(new SharedArrayBuffer(4));
    globalThis.h20SetInspection = async enabled => {
      const { h20Inspection } = await import('./runtime/runtime.js');
      h20Inspection(enabled);
    };
  </script>`;
  const html = files.get('index.html').toString('utf8');
  files.set('index.html', Buffer.from(html.replace('<script', `${initialization}<script`)));
}
files.set('runtime/runtime.js', Buffer.from(runtime));
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const contents = files.get(path.slice(1));
  const headers = {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cache-Control': 'no-store', 'Content-Type': path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
  };
  if (!contents) return response.writeHead(path === '/favicon.ico' ? 204 : 404, headers).end();
  response.writeHead(200, headers).end(contents);
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/index.html`;
let browser;
let gecko;
const windows = process.platform === 'win32' && engine !== 'firefox' ? winProbe(join(h15, '../h01/consumer/chrome_memory.py')) : null;

try {
  const args = process.platform === 'linux' && engine !== 'firefox' ? ['--no-sandbox'] : [];
  if (engine === 'firefox') gecko = await openFirefox(options.geckodriver, options.executable, result);
  else browser = await chromium.launch({ headless: true, args, channel: engine === 'edge' ? 'msedge' : undefined,
    executablePath: options.executable });
  const context = await browser?.newContext();
  const page = await context?.newPage();
  const cdp = page ? await context.newCDPSession(page) : null;
  const system = await browser?.newBrowserCDPSession();
  const allocator = options.allocator === 'on' ? await memoryInfra(system) : null;
  const heap = cdp ? await workerSessions(cdp) : null;
  const errors = [];
  const global = anchor ? 'h15' : 'h20';
  if (gecko) {
    await gecko.navigate(url);
    await gecko.execute(async global => {
      for (let i = 0; i < 100; i++) {
        if (globalThis[global]) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error(`Missing ${global}`);
    }, [global]);
  } else {
    page.on('pageerror', error => errors.push(error.message));
    assert.ok((await page.goto(url)).ok());
    await page.waitForFunction(`Boolean(globalThis.${global})`);
    if (inspection && arv) await page.evaluate(() => { globalThis.h20Gate = new Int32Array(new SharedArrayBuffer(4)); });
  }
  const call = (method, ...args) => watched(gecko ?
    gecko.execute((key, action, values) => globalThis[key][action](...values), [global, method, args]) :
    page.evaluate(({ global, method, args }) => globalThis[global][method](...args), { global, method, args }),
  `${mode}.${method}`, 30000);
  await call('open', mode);
  if (anchor) await call('pulse', 1, 0);
  const environment = {
    mode, cache, engine, version: gecko?.version ?? browser.version(), os: `${process.platform} ${release()} ${process.arch}`,
    node: process.version, cpu: cpus()[0]?.model, memoryBytes: totalmem(),
    seconds, period, count, sampleSeconds, rounds, snapshots: [...snapshots], started: new Date().toISOString(),
    snapshotProtocol: heap && inspection ? 'worker target CDP' : null,
    memoryProtocol: gecko ? 'Firefox nsIMemoryReporterManager.getReportsExtended' : 'CDP Runtime.getHeapUsage', inspection,
    playwright: require('playwright/package.json').version, allocatorDumps: Boolean(allocator),
    assets: Object.fromEntries([...files].map(([name, data]) => [name, digest(data)])),
  };
  await writeFile(join(result, 'environment.json'), JSON.stringify(environment, null, 2) + '\n');
  let entries = 0;
  let late = 0;
  let wallStart = performance.now();
  let selected;

  async function memory(phase, round) {
    assert.deepEqual(errors, []);
    const shared = await call('snapshot', round);
    const workers = heap ? await heap.usage() : [];
    const pageHeap = cdp ? await cdp.send('Runtime.getHeapUsage') : null;
    const processes = system ? (await system.send('SystemInfo.getProcessInfo')).processInfo : [];
    const renderers = processes.filter(item => item.type === 'renderer');
    const counters = windows ? await windows.read(renderers.map(item => item.id)) : null;
    const rendererBytes = windows ? renderers.map(({ id }) => ({ pid: id, ...counters.get(id) })) :
      await Promise.all(renderers.map(async ({ id }) => {
        const data = await readFile(`/proc/${id}/smaps_rollup`, 'utf8');
        const metric = key => Number(new RegExp(`^${key}: +([0-9]+)`, 'mu').exec(data)?.[1]) * 1024;
        return { pid: id, privateResidentBytes: metric('Private_Clean') + metric('Private_Dirty'), residentBytes: metric('Rss') };
      }));
    const row = { phase, round, entries, late, elapsedMs: performance.now() - wallStart, shared, workers, pageHeap,
      rendererBytes, freeBytes: freemem() };
    await record(row);
    assert.ok(row.freeBytes > 768 * 2 ** 20, 'Less than 768 MiB available');
    if (allocator && (phase !== 'active' || round === rounds)) {
      await withInspector(() => allocator.capture(phase, renderers.map(item => item.id)));
    }
    return workers;
  }

  async function withInspector(callback) {
    if (!arv || !inspection) return callback();
    const gate = enabled => gecko ? gecko.execute(enabled => globalThis.h20SetInspection(enabled), [enabled]) :
      page.evaluate(async enabled => {
        const { h20Inspection } = await import('./runtime/runtime.js');
        h20Inspection(enabled);
      }, enabled);
    await gate(true);
    let failed = false;
    try { return await callback(); }
    catch (error) { failed = true; throw error; }
    finally {
      try { await gate(false); } catch (error) { if (!failed) throw error; }
    }
  }

  async function capture(phase, workers) {
    if (gecko && snapshots.has(phase)) {
      await withInspector(async () => {
        const report = await gecko.memory(new URL(url).host, phase === 'gc', true);
        const text = JSON.stringify(report, null, 2) + '\n';
        const file = `firefox-${phase}.json`;
        await writeFile(join(result, file), text);
        await record({ phase: 'firefox-memory', checkpoint: phase, entries, file, sha256: digest(text) });
        console.log(`${tag}: Firefox memory reports ${phase}, ${report.worker.length} worker entries`);
      });
      return;
    }
    if (!heap || !inspection || !snapshots.has(phase)) return;
    if (!workers.length) throw new Error('No attached worker for snapshot');
    const wanted = workers.find(worker => worker.targetId === selected) ??
      workers.reduce((a, b) => a.usedSize >= b.usedSize ? a : b);
    selected = wanted.targetId;
    const file = `worker-${phase}.heapsnapshot`;
    const before = performance.now();
    let saved;
    try { saved = await withInspector(() => heap.snapshot(wanted, join(result, file))); }
    catch (error) {
      await record({ phase: 'snapshot-failed', checkpoint: phase, entries, targetId: selected, workerUrl: wanted.url, file,
        message: String(error) });
      throw error;
    }
    await record({ phase: 'snapshot', checkpoint: phase, entries, targetId: selected, workerUrl: wanted.url, file,
      ...saved, captureMs: performance.now() - before });
    console.log(`${tag}: workspace snapshot ${phase} ${Math.round(saved.bytes / 2 ** 20)} MiB`);
  }

  await capture('0', await memory('baseline', 0));
  wallStart = performance.now();
  let pauses = 0;
  for (let round = 1; round <= rounds; round++) {
    const due = wallStart + pauses + (round - 1) * period;
    if (performance.now() < due) await delay(due - performance.now());
    if (performance.now() - due >= period) late++;
    const amount = anchor ? [64, 128, 256][(round - 1) % 3] : count;
    const batch = await call('pulse', round, amount);
    if (anchor) {
      let expected = 0;
      for (let index = 0; index < amount; index++) expected += index < 2 || (index & 15) === 0 ? 2 : 1;
      assert.equal(batch.entries, 2 * expected);
    } else assert.equal(batch.entries, amount);
    entries += batch.entries;
    const elapsed = round * period / 1000;
    if (round === rounds || elapsed % sampleSeconds === 0 || snapshots.has(String(elapsed))) {
      const checkpoint = wallStart + pauses + round * period;
      if (performance.now() < checkpoint) await delay(checkpoint - performance.now());
      const before = performance.now();
      await capture(String(elapsed), await memory('active', round));
      pauses += performance.now() - before;
      console.log(`${tag}: ${elapsed}/${seconds}s, ${entries} entries`);
    }
  }
  await call('cleanup');
  const finalRound = anchor ? 0 : rounds;
  await delay(1000);
  await memory('roots-cleared-before-gc', finalRound);
  if (heap && inspection) {
    await withInspector(async () => {
      for (let pass = 0; pass < 2; pass++) {
        for (const worker of await heap.usage()) await heap.send(worker.sessionId, 'HeapProfiler.collectGarbage');
        await delay(1000);
      }
      await memory('after-forced-gc', finalRound);
    });
    await capture('gc', await heap.usage());
    await memory('after-snapshot', finalRound);
  }
  if (gecko) await capture('gc', []);
  await call('stop');
  await delay(2000);
  await memory('pool-stopped', finalRound);
  if (allocator) await writeFile(join(result, 'allocator.json'), JSON.stringify(await allocator.stop()) + '\n');
  await record({ phase: 'done', rounds, entries, late, elapsedMs: performance.now() - wallStart,
    measurementPausesMs: pauses, finished: new Date().toISOString() });
} catch (error) {
  await record({ phase: 'error', message: error.stack });
  throw error;
} finally {
  await gecko?.close();
  await browser?.close();
  windows?.close();
  server.close();
}
