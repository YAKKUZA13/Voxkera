import { readFile, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const read = async file => {
  const contents = await readFile(file);
  return JSON.parse(file.endsWith('.gz') ? gunzipSync(contents).toString() : contents.toString());
};
const median = values => {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const center = Math.floor(sorted.length / 2);
  if (!sorted.length) return null;
  return sorted.length % 2 ? sorted[center] : (sorted[center - 1] + sorted[center]) / 2;
};
const metrics = {
  frameP50Ms: row => row.frame.p50,
  frameP95Ms: row => row.frame.p95,
  frameP99Ms: row => row.frame.p99,
  cpuP95Ms: row => row.cpu.p95,
  gpuP95Ms: row => row.gpu.p95,
  firstFrameMs: row => row.navToFirstFrameMs,
  drawCalls: row => row.scene.drawCalls,
  triangles: row => row.scene.estimatedTriangles,
  ticks: row => row.simulatedTicks,
  skippedTicks: row => row.skippedTicks,
  tickP95Ms: row => row.simulation.p95,
  tickP99Ms: row => row.simulation.p99,
  snapshotAgeP95Ms: row => row.stageIv?.transport?.snapshotAgeMs.p95,
  snapshotAgeP99Ms: row => row.stageIv?.transport?.snapshotAgeMs.p99,
  inputP95Ms: row => row.inputToRenderSubmission.p95,
  inputP99Ms: row => row.inputToRenderSubmission.p99,
  inputCount: row => row.inputToRenderSubmission.samples,
  boundsMsPerUpdate: row => {
    const data = row.stageIv?.packedBatches?.map(batch => batch.bounds).filter(Boolean) ?? [];
    const updates = data.reduce((sum, item) => sum + item.boundsUpdates, 0);
    return updates ? data.reduce((sum, item) => sum + item.boundsMs, 0) / updates : null;
  },
};

function compared(results, scenario, control, candidate) {
  const reference = results.filter(row => row.case === scenario && row.variant === control);
  const alternative = results.filter(row => row.case === scenario && row.variant === candidate);
  const blocks = new Map(alternative.map(row => [row.block, row]));
  return Object.fromEntries(Object.entries(metrics).map(([name, value]) => {
    const pairs = reference.flatMap(row => {
      const peer = blocks.get(row.block);
      if (!peer) return [];
      const before = value(row), after = value(peer);
      if (![before, after].every(Number.isFinite)) return [];
      return [{ block: row.block, before, after, delta: after - before,
        deltaPct: before ? (after - before) / before * 100 : null }];
    });
    return [name, { before: median(pairs.map(pair => pair.before)), after: median(pairs.map(pair => pair.after)),
      medianDelta: median(pairs.map(pair => pair.delta)), medianDeltaPct: median(pairs.map(pair => pair.deltaPct)),
      decreased: pairs.filter(pair => pair.delta < 0).length, pairs }];
  }));
}

function game(data) {
  const { results, variants } = data;
  return [...new Set(results.map(row => row.case))].map(scenario => {
    const row = results.find(item => item.case === scenario);
    return { scenario, config: row.config, dungeonHash: row.dungeonHash,
      variants: variants.map(({ id }) => ({ id, trials: results.filter(item => item.case === scenario && item.variant === id).length })),
      paired: variants.length === 2 ? compared(results, scenario, variants[0].id, variants[1].id) : null };
  });
}

function locations(nodes) {
  return new Map(nodes.map(({ id, callFrame }) => [id, {
    name: callFrame.functionName || '(anonymous)', url: callFrame.url, line: callFrame.lineNumber + 1,
  }]));
}

function ranking(samples, site, name) {
  const sums = new Map();
  for (const [id, count] of samples) sums.set(id, (sums.get(id) ?? 0) + count);
  return [...sums].sort((a, b) => b[1] - a[1]).slice(0, 15)
    .map(([id, count]) => ({ ...site.get(id), [name]: count }));
}

function heap(profile) {
  const nodes = [], pending = [profile.head];
  while (pending.length) {
    const item = pending.pop();
    nodes.push(item);
    pending.push(...item.children);
  }
  return ranking(profile.samples.map(sample => [sample.nodeId, sample.size]), locations(nodes), 'sampledBytes');
}

const [output, ...inputs] = process.argv.slice(2);
if (!output || !inputs.length) throw new Error('Expected output and one or more game trial or CDP profile paths');
const summary = {};
for (const input of inputs) {
  const data = await read(input);
  const key = input.split(/[\\/]/).at(-1);
  if (data.results) summary[key] = game(data);
  else if (data.nodes && data.timeDeltas) summary[key] = ranking(
    data.samples.map((id, index) => [id, data.timeDeltas[index] / 1000]), locations(data.nodes), 'sampledSelfMs');
  else if (data.head) summary[key] = heap(data);
  else throw new Error(`Unknown evidence schema for ${input}`);
}
await writeFile(output, JSON.stringify(summary, null, 2) + '\n');
