import assert from 'node:assert/strict';
import { createWriteStream, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { createApp } from '../apps/server/src/app.ts';

// Copy into scripts/ of a Wave D game snapshot with the gameplay frame probe.
const { values } = parseArgs({ options: {
  label: { type: 'string' }, out: { type: 'string' },
  runs: { type: 'string', default: '5' }, cycles: { type: 'string', default: '6' },
  dist: { type: 'string', default: 'dist' },
  'extra-snapshots': { type: 'boolean' },
} });
assert.ok(values.label && values.out);
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const app = createApp({ storePath: join(mkdtempSync(join(out, 'db-')), 'db.json') });
let browser, server;
const startup = [];
const retained = [];
const viewport = { width: 1280, height: 720 };
const frameReady = () => window.__stageI.first !== null;
const save = (suffix, value) =>
  writeFileSync(join(out, `${values.label}-${suffix}.json`), JSON.stringify(value, null, 2));
try {
  const api = await app.listen(0);
  server = await preview({
    root: resolve('apps/web'), configFile: resolve('apps/web/vite.config.ts'), logLevel: 'warn',
    build: { outDir: values.dist },
    preview: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: `http://127.0.0.1:${api}` } } },
  });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const route = `${origin}/#/play/hollow-vestibule?mode=sandbox&class=witch&asset-policy=eager`;
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11'] });

  async function createPage() {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.addInitScript(() => {
      const state = { first: null, firstSubmitted: null, templates: [], tasks: [] };
      window.__stageI = state;
      window.__waveDNeedsFirst = true;
      window.__waveDAsset = (id, started, finished, ok) => {
        state.templates.push({ id, started, finished, ok });
      };
      window.__waveDFrame = (snapshot, _simMs, ready, meshes) => {
        if (!snapshot?.entities.some(entity => entity.kind === 'player') || !meshes) return;
        const now = performance.now();
        state.firstSubmitted ??= now;
        if (ready) {
          state.first ??= now;
          window.__waveDNeedsFirst = false;
        }
      };
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
        new PerformanceObserver(list => state.tasks.push(...list.getEntries().map(entry =>
          [entry.startTime, entry.duration]))).observe({ type: 'longtask', buffered: true });
      }
    });
    return { context, page, cdp };
  }

  for (let i = 0; i < Number(values.runs); i++) {
    const { context, page, cdp } = await createPage();
    try {
      if (i === 0) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
        await cdp.send('Profiler.start');
      }
      await page.goto(route, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(frameReady, undefined, { timeout: 60000 });
      if (i === 0) save('startup-cpu', (await cdp.send('Profiler.stop')).profile);
      startup.push(await page.evaluate(() => ({
        ...window.__stageI, navigation: performance.getEntriesByType('navigation')[0]?.toJSON(),
        resources: performance.getEntriesByType('resource').map(entry => entry.toJSON()),
      })));
    } finally { await context.close(); }
  }
  save('startup', startup);
  if (Number(values.cycles) === 0) console.log(JSON.stringify({ label: values.label, first: startup.map(row => row.first) }));
  else {
  const { context, page, cdp } = await createPage();
  try {
    await page.goto(`${origin}/#/atlas`);
    async function heap() {
      await cdp.send('HeapProfiler.collectGarbage');
      const [memory, counters] = await Promise.all([
        cdp.send('Runtime.getHeapUsage'),
        cdp.send('Memory.getDOMCounters'),
      ]);
      return { ...memory, ...counters };
    }
    const baseline = await heap();
    async function snapshot(phase) {
      const chunks = [];
      const listener = ({ chunk }) => chunks.push(chunk);
      cdp.on('HeapProfiler.addHeapSnapshotChunk', listener);
      try {
        await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
        await pipeline(chunks, createGzip(), createWriteStream(join(out, `${values.label}-${phase}.heapsnapshot.gz`)));
      } finally { cdp.off('HeapProfiler.addHeapSnapshotChunk', listener); }
    }
    await snapshot('atlas-baseline');
    for (let i = 0; i < Number(values.cycles); i++) {
      await page.evaluate(hash => { window.__stageI.first = null; window.__waveDNeedsFirst = true; location.hash = hash; },
        new URL(route).hash);
      await page.waitForFunction(frameReady, undefined, { timeout: 60000 });
      const live = await heap();
      if (i === 0 && values['extra-snapshots']) await snapshot('live-first');
      await page.evaluate(() => { location.hash = '#/atlas'; });
      await page.locator('.play-canvas').waitFor({ state: 'detached' });
      const disposed = await heap();
      retained.push({ cycle: i + 1, live, disposed });
      if (i === 0 && values['extra-snapshots']) await snapshot('atlas-warm');
    }
    if (retained.length) await snapshot('atlas-after');
    save('retention', { baseline, cycles: retained });
    console.log(JSON.stringify({ label: values.label, browser: browser.version(),
      first: startup.map(row => Math.round(row.first)), baseline: baseline.usedSize,
      disposed: retained.map(row => row.disposed.usedSize) }));
  } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  await app.close();
}
