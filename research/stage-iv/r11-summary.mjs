import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const [metricsPath, attributionPath, outputPath] = process.argv.slice(2);
assert.ok(metricsPath && attributionPath && outputPath, 'Pass trial metrics, profile attribution and summary paths');
const read = path => {
  const contents = readFileSync(path);
  return JSON.parse(path.endsWith('.gz') ? gunzipSync(contents).toString() : contents.toString());
};
const { results, environment, variants } = read(metricsPath);
const attributed = read(attributionPath);
const modes = [...new Set(results.map(row => row.presentationFps))];
const median = values => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const index = Math.floor(sorted.length / 2);
  return sorted.length === 0 ? null
    : sorted.length % 2 ? sorted[index] : (sorted[index - 1] + sorted[index]) / 2;
};
const fraction = (after, before) => before ? 100 * (after / before - 1) : null;
function summary(pairs) {
  return {
    before: median(pairs.map(pair => pair.before)),
    after: median(pairs.map(pair => pair.after)),
    pairedDeltaPct: median(pairs.map(pair => fraction(pair.after, pair.before))),
    wins: pairs.filter(pair => pair.after < pair.before).length,
    pairs,
  };
}
const analysis = modes.map(mode => {
  const trials = results.filter(row => row.presentationFps === mode);
  const controls = trials.filter(row => row.variant === 'baseline');
  const historical = trials.filter(row => row.variant === 'stage-iii');
  const candidates = new Map(trials.filter(row => row.variant === 'candidate').map(row => [row.block, row]));
  const bytesPerSecond = row => row.sampledAllocationBytes / (row.profileWindowMs / 1000);
  const routePerSecond = name => row => {
    const key = `${row.block}.${row.case}.${row.variant}`;
    if (!attributed[key]) return null;
    return (attributed[key].routes[name] ?? 0) / (row.profileWindowMs / 1000);
  };
  const paired = (rows, getter) => summary(rows.flatMap(row => {
    const after = candidates.get(row.block);
    if (!after) return [];
    const beforeValue = getter(row);
    const afterValue = getter(after);
    return Number.isFinite(beforeValue) && Number.isFinite(afterValue)
      ? [{ block: row.block, before: beforeValue, after: afterValue }] : [];
  }));
  return {
    mode,
    gameplayHash: trials[0].dungeonHash,
    trials: trials.map(row => ({
      block: row.block, variant: row.variant, fps: row.frame.samples * 1000 / row.elapsedMs,
      windowMs: row.profileWindowMs, frameP95Ms: row.frame.p95, cpuP95Ms: row.cpu.p95,
      skippedTicks: row.skippedTicks, simulatedTicks: row.simulatedTicks,
      reliableDelivery: row.snapshotTransport?.reliableDelivery,
      sampledBytesPerSecond: bytesPerSecond(row),
      inRunHeapMB: row.retainedHeap?.filter(checkpoint => Number.isInteger(checkpoint.phase))
        .map(checkpoint => checkpoint.after.usedSize / 1e6),
      disposedHeapMB: row.retainedHeap?.filter(checkpoint => String(checkpoint.phase).startsWith('disposed-'))
        .map(checkpoint => checkpoint.after.usedSize / 1e6),
    })),
    historicalAllocationBytesPerSecond: paired(historical, bytesPerSecond),
    combinedAllocationBytesPerSecond: paired(controls, bytesPerSecond),
    combinedFrameP95Ms: paired(controls, row => row.frame.p95),
    combinedCpuP95Ms: paired(controls, row => row.cpu.p95),
    combinedSceneP95Ms: paired(controls, row => row.renderPhases.sceneMs.p95),
    combinedDecodeP50Ms: paired(controls, row => row.snapshotTransport?.decodeMs?.p50),
    combinedDecodeP95Ms: paired(controls, row => row.snapshotTransport?.decodeMs?.p95),
    routes: Object.fromEntries(['shaderDefineSerialization', 'coreAnimator', 'presentationAnimator',
      'receiver', 'compactDecoder'].map(name => [name, paired(controls, routePerSecond(name))])),
  };
});

writeFileSync(outputPath, JSON.stringify({ environment, variants: variants.map(({ id, manifest }) => ({
  id, revision: manifest.revision, fixture: manifest.fixture, dependencyLock: manifest.dependencyLock,
})), analysis }, null, 2) + '\n');
