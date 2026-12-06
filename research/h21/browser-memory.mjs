import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { collectRuntimeProfile } from '../../scripts/runtime-model-profiles.mjs';

const readProfile = file => JSON.parse(gunzipSync(readFileSync(file)));
const usage = cdp => cdp.send('Runtime.getHeapUsage');

async function collectedUsage(cdp) {
  await cdp.send('HeapProfiler.collectGarbage');
  return usage(cdp);
}

function sampledBytes(node) {
  return node.selfSize + node.children.reduce((sum, child) => sum + sampledBytes(child), 0);
}

function gcStats(output, label) {
  const { traceEvents } = readProfile(join(output, label + '.trace.json.gz'));
  const start = traceEvents.find(event => event.name === label + ':start');
  const end = traceEvents.find(event => event.name === label + ':end' && event.pid === start?.pid);
  if (!start || !end) return { count: null, pauseMs: null, maxPauseMs: null, source: 'Renderer workload markers missing' };
  const garbageCollections = traceEvents.filter(event =>
    event.pid === start.pid && event.tid === start.tid && event.ts >= start.ts && event.ts <= end.ts &&
    event.ph === 'X' && ['MinorGC', 'MajorGC'].includes(event.name) && Number.isFinite(event.dur));
  if (!garbageCollections.length) return {
    count: 0, pauseMs: null, maxPauseMs: null, source: 'No MinorGC/MajorGC complete events in the marked renderer interval',
  };
  return {
    count: garbageCollections.length, pauseMs: garbageCollections.reduce((sum, sample) => sum + sample.dur, 0) / 1000,
    maxPauseMs: Math.max(...garbageCollections.map(sample => sample.dur)) / 1000, source: 'CDP tracing MinorGC/MajorGC',
  };
}

export const profileScenarios = ['recipe-knight', 'sparse-2', 'sparse-4'];

export async function profileMemory(page, output, variant, scenario) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const coldBefore = await collectedUsage(cdp);
    const label = variant + '-' + scenario;
    const measure = repeats => page.evaluate(({ name, repeats }) => window.__h21.measure(name, repeats), { name: scenario, repeats });
    const dispose = () => page.evaluate(() => window.__h21.dispose());
    const retain = () => page.evaluate(() => window.__h21.retainLast());
    const first = await measure(1);
    const coldWeight = await retain();
    assert.equal(first.checksum, coldWeight);
    const coldLive = await collectedUsage(cdp);
    await dispose();
    const coldCleared = await collectedUsage(cdp);
    await measure(8);
    await dispose();
    const before = await collectedUsage(cdp);
    const operations = 40;
    const { peakUsedSize, checksum } = await collectRuntimeProfile(page, output, label, async () => {
      let total = 0, peakUsedSize = 0;
      await page.evaluate(label => performance.mark(label + ':start'), label);
      for (let i = 0; i < operations; i += 4) {
        const result = await measure(4);
        total += result.checksum;
        peakUsedSize = Math.max(peakUsedSize, (await usage(cdp)).usedSize);
      }
      await page.evaluate(label => {
        performance.mark(label + ':end');
        performance.clearMarks();
      }, label);
      return { peakUsedSize, checksum: total };
    });
    const live = await retain();
    assert.equal(checksum, live * operations);
    assert.equal(live, coldWeight);
    const retained = await collectedUsage(cdp);
    await dispose();
    const cleared = await collectedUsage(cdp);
    assert.deepEqual(await page.evaluate(() => window.__h21.retainedWeights()), []);
    const profile = readProfile(join(output, label + '.heapprofile.gz'));
    return { scenario, operations, outputWeight: live,
      cold: { before: coldBefore, retained: coldLive, cleared: coldCleared,
        liveHeapDeltaBytes: coldLive.usedSize - coldBefore.usedSize,
        heapAfterClearDeltaBytes: coldCleared.usedSize - coldBefore.usedSize },
      warm: { before, peakUsedSize, retained, cleared,
        liveHeapDeltaBytes: retained.usedSize - before.usedSize,
        heapAfterClearDeltaBytes: cleared.usedSize - before.usedSize,
        sampledAllocationBytes: sampledBytes(profile.head), gc: gcStats(output, label) } };
  } finally { await cdp.detach(); }
}

export async function runChurn(page, output, variant, durationMs) {
  const cdp = await page.context().newCDPSession(page);
  const rawFile = join(output, variant + '-heap.ndjson');
  const checkpoints = [];
  const save = sample => {
    checkpoints.push(sample);
    appendFileSync(rawFile, JSON.stringify(sample) + '\n');
  };
  try {
    const churn = repeats => page.evaluate(repeats => window.__h21.churn(repeats), repeats);
    const dispose = () => page.evaluate(() => window.__h21.dispose());
    await churn(8);
    await dispose();
    const before = await collectedUsage(cdp);
    const start = performance.now();
    const samplePeriod = Math.min(30_000, Math.max(500, durationMs / 20));
    let checkpointAt = 0, previous = 8, accumulated = 0, completedIterations = 0;
    while (performance.now() - start < durationMs) {
      const result = await churn(4);
      assert.ok(result.checksum > 0);
      assert.equal(result.iterations, previous + 4);
      previous = result.iterations;
      completedIterations += 4;
      accumulated += result.checksum;
      const elapsedMs = performance.now() - start;
      if (elapsedMs >= checkpointAt) {
        const sample = await usage(cdp);
        await dispose();
        const afterDispose = await collectedUsage(cdp);
        assert.deepEqual(await page.evaluate(() => window.__h21.retainedWeights()), []);
        save({ elapsedMs, iterations: completedIterations, sample, afterDispose });
        checkpointAt = elapsedMs + samplePeriod;
      }
    }
    const fullElapsedMs = performance.now() - start;
    await dispose();
    const after = await collectedUsage(cdp);
    assert.deepEqual(await page.evaluate(() => window.__h21.retainedWeights()), []);
    save({ elapsedMs: fullElapsedMs, iterations: completedIterations, final: true, afterDispose: after });
    writeFileSync(rawFile + '.gz', gzipSync(readFileSync(rawFile)));
    return {
      durationMs: fullElapsedMs, completedIterations, checksum: accumulated, before, after,
      peakSampleUsedSize: Math.max(...checkpoints.flatMap(({ sample }) => sample ? [sample.usedSize] : [])),
      minPostDisposeUsedSize: Math.min(...checkpoints.map(({ afterDispose }) => afterDispose.usedSize)),
      maxPostDisposeUsedSize: Math.max(...checkpoints.map(({ afterDispose }) => afterDispose.usedSize)),
      note: 'Fixed time churn: varying recipe keys, two sparse maps, one held output. Forced GC at equal target cadence. Throughput is diagnostic.',
    };
  } finally { await cdp.detach(); }
}

