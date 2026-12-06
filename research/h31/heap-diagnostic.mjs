import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createGunzip } from 'node:zlib';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { root } from '../../scripts/lib.mjs';
import { verifyEvents } from './oracle.mjs';

const parsed = parseArgs({ allowPositionals: true, options: { cycles: { type: 'string' } } });
assert.equal(parsed.positionals.length, 1, 'Pass the completed H31 endurance directory');
const runRoot = resolve(root, parsed.positionals[0]);
const count = Number(parsed.values.cycles ?? 60);
assert.ok(Number.isSafeInteger(count) && count > 0);
const runFile = file => JSON.parse(readFileSync(join(runRoot, file + '.json'), 'utf8'));
const config = runFile('config'), environment = runFile('environment');
assert.equal(config.mode, 'endurance');
const variants = ['actual', config.longCandidate];
for (const variant of variants) assert.equal(runFile(variant + '-endurance').outcome, 'completed');

const traces = [];
const fileInput = createReadStream(join(runRoot, 'trials.ndjson.gz'));
const lines = createInterface({ input: fileInput.pipe(createGunzip()), crlfDelay: Infinity });
try {
  for await (const line of lines) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.variant !== 'actual') break;
    assert.equal(row.outcome, 'completed');
    assert.equal(row.block, traces.length);
    assert.equal(row.traceId, createHash('sha256').update(JSON.stringify(row.details.offered)).digest('hex'));
    traces.push({ block: row.block, traceId: row.traceId, seed: row.seed, offered: row.details.offered,
      inputOffsets: row.details.inputSent.map(event => event.target) });
    if (traces.length === count) break;
  }
} finally { fileInput.destroy(); }
assert.equal(traces.length, count);

const parent = join(root, 'artifacts/research/h31');
mkdirSync(parent, { recursive: true });
const out = mkdtempSync(join(parent, 'heap-diagnostic-'));
const write = (file, value) => writeFileSync(join(out, file + '.json'), JSON.stringify(value, null, 2) + '\n');
write('config', { source: runRoot, revision: config.revision, build: config.provenance, environment, cycles: count,
  seedBase: config.enduranceSeedBase, variants, traces: traces.map(({ block, traceId, seed }) => ({ block, traceId, seed })),
  order: variants, method: 'Identical offered cycles with a forced GC immediately before each of three heap observations' });

const server = await preview({
  root: fileURLToPath(new URL('.', import.meta.url)), configFile: false, logLevel: 'error',
  build: { outDir: join(runRoot, 'build') },
  preview: { host: '127.0.0.1', port: 0, open: false, strictPort: true },
});
let browser;
const arms = [];

async function diagnosticCycle(page, variant, fixture) {
  const block = fixture.block;
  const spec = { id: 'overload-recovery', mix: 'mixed', multiplier: [2, 5, 10][block % 3],
    initialMs: 160, burstMs: 180, steadyMs: 360, priorities: true, switchAt: block % 5 === 4 ? 230 : undefined };
  const cancel = new AbortController();
  const result = page.evaluate(({ variant, spec, trace }) => window.__h31.replay(variant, spec, trace), { variant, spec, trace: fixture.offered });
  void result.catch(() => {});
  const drive = (async () => {
    await page.waitForFunction(() => window.__h31.active(), null, { polling: 10, timeout: 8000 });
    const inputBegin = performance.now();
    for (const target of fixture.inputOffsets) {
      const remaining = target - (performance.now() - inputBegin);
      if (remaining > 0) await delay(remaining, null, { signal: cancel.signal });
      if (cancel.signal.aborted) return;
      await page.keyboard.press('KeyD');
    }
    await page.evaluate(() => window.__h31.inputDone());
  })();
  void drive.catch(() => {});
  try {
    const [data] = await Promise.race([
      Promise.all([result, drive]),
      delay(55_000, null, { signal: cancel.signal }).then(() => { throw new Error('Heap diagnostic cycle timeout'); }),
    ]);
    const proof = verifyEvents(data.events, fixture.offered, {
      maxActive: config.limits.maxActive, publicBaseline: variant === 'actual',
      ...(variant === 'multi-resource' ? { readySlots: config.limits.readySlots, readyBytes: config.limits.readyBytes } : {}),
    });
    assert.deepEqual(data.errors, []);
    assert.equal(data.owned + data.templates + data.admission.active + data.admission.waiting + data.ready.slots + data.ready.bytes, 0);
    assert.equal(data.quota.sourceBytes + data.quota.active + data.quota.waiting + data.quota.preparedBytes +
      data.quota.reservedBytes + data.quota.spawning + data.quota.publication.queuedSteps, 0);
    const inputCount = data.inputs.filter(input => Number.isFinite(input.frameAt)).length;
    return { block, seed: fixture.seed, traceId: fixture.traceId, durationMs: data.durationMs, reference: proof,
      inputCount, reservedAfter: data.quota.reservedBytes, readyAfter: data.ready.bytes };
  } finally { cancel.abort(); }
}

try {
  browser = await chromium.launch({ channel: environment.channel === 'playwright' ? undefined : environment.channel,
    headless: true, args: environment.args });
  for (const variant of variants) {
    const page = await browser.newPage({ viewport: environment.viewport, deviceScaleFactor: environment.dpr });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const contexts = new Map(), cdp = await page.context().newCDPSession(page);
    cdp.on('Runtime.executionContextCreated', ({ context }) => contexts.set(context.id, Boolean(context.auxData?.isDefault)));
    cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => contexts.delete(executionContextId));
    cdp.on('Runtime.executionContextsCleared', () => contexts.clear());
    const status = { variant, outcome: 'running', checkpoints: [], cycles: 0, offered: 0, published: 0 };
    try {
      await cdp.send('Runtime.enable');
      await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/browser.html');
      await page.waitForFunction(() => window.__h31);
      await page.evaluate(() => window.__h31.prepare());
      const checkpoint = async name => {
        const beforeGC = await cdp.send('Runtime.getHeapUsage');
        await cdp.send('HeapProfiler.collectGarbage');
        const afterGC = await cdp.send('Runtime.getHeapUsage');
        let dom = null, domUnavailable = null;
        try { dom = await cdp.send('Memory.getDOMCounters'); }
        catch (error) { domUnavailable = error.message; }
        status.checkpoints.push({ name, beforeGC, afterGC, dom, domUnavailable,
          executionContexts: contexts.size, defaultContexts: [...contexts.values()].filter(Boolean).length });
        write(variant + '-diagnostic', status);
      };
      await checkpoint('warm-initial');
      for (const fixture of traces) {
        const record = await diagnosticCycle(page, variant, fixture);
        appendFileSync(join(out, variant + '-cycles.ndjson'), JSON.stringify(record) + '\n');
        status.cycles++;
        status.offered += record.reference.jobs;
        status.published += record.reference.published;
      }
      await checkpoint('drained-before-dispose');
      const cleanup = await page.evaluate(() => window.__h31.dispose());
      assert.ok(cleanup.sceneDisposed && cleanup.meshes + cleanup.materials + cleanup.transformNodes === 0);
      assert.equal(cleanup.pipeline.workersStarted, cleanup.pipeline.workersStopped);
      assert.deepEqual(errors, []);
      status.cleanup = cleanup;
      await delay(200);
      await checkpoint('disposed-page-still-open');
      status.outcome = 'completed';
      write(variant + '-diagnostic', status);
      arms.push(status);
    } catch (error) {
      write(variant + '-diagnostic', { ...status, outcome: 'failed', error: error.stack });
      throw error;
    } finally {
      await cdp.detach();
      await page.close();
    }
  }
  write('summary', { arms, outcome: 'completed', interpretation: 'A matched finite-repeat diagnostic. Heap includes renderer JS, not RSS or VRAM and no retaining path was collected.' });
} catch (error) {
  write('failure', { error: error.stack });
  throw error;
} finally {
  await browser?.close();
  await server.close();
  console.log(out);
}

