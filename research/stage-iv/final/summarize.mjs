import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

const { values } = parseArgs({ options: {
  screen: { type: 'string' }, input: { type: 'string' }, transport: { type: 'string' },
  allocations: { type: 'string' }, retained: { type: 'string' },
  'soak-control': { type: 'string' }, 'soak-candidate': { type: 'string' },
  'baseline-id': { type: 'string', default: 'baseline' },
  'candidate-id': { type: 'string', default: 'candidate' },
  'out-dir': { type: 'string', default: 'research/stage-iv/final' },
} });

const out = resolve(values['out-dir']);
const supplied = ['screen', 'input', 'transport', 'allocations', 'retained', 'soak-control', 'soak-candidate'];
const records = Object.fromEntries(await Promise.all(supplied.map(async key => {
  const file = values[key];
  if (!file) return [key, null];
  const body = await readFile(file);
  const json = JSON.parse((file.endsWith('.gz') ? gunzipSync(body) : body).toString('utf8').replace(/^\uFEFF/, ''));
  return [key, { path: relative(out, resolve(file)).replaceAll('\\', '/'), json }];
})));
const inputFiles = Object.fromEntries(supplied.map(key => [key, records[key]?.path ?? null]));
const baselineId = values['baseline-id'], candidateId = values['candidate-id'];
const finite = value => typeof value === 'number' && Number.isFinite(value);
const rowsOf = artifact => artifact?.json.results ?? artifact?.json.trials ?? [];
const metric = (row, key) => finite(row?.[key]) ? row[key] : null;
const median = values => {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

function matchingRows(artifact, select = () => true) {
  const pairs = new Map();
  for (const row of rowsOf(artifact)) {
    if (!select(row) || ![baselineId, candidateId].includes(row.variant)) continue;
    const block = row.block ?? 0, investigation = row.case ?? 0, key = row.pairKey ?? `${investigation}:${block}`;
    const pair = pairs.get(key) ?? { block, case: investigation, key };
    const mode = row.variant === baselineId ? 'baseline' : 'candidate';
    if (pair[mode]) throw new Error(`Duplicate ${mode} in pair ${key}`);
    pair[mode] = row;
    pairs.set(key, pair);
  }
  return [...pairs.values()].filter(pair => pair.baseline && pair.candidate).map(pair => {
    for (const key of ['seed', 'dungeonHash', 'fixtureIdentity', 'observedTick', 'scopeId']) {
      const a = pair.baseline[key], b = pair.candidate[key];
      if ((a !== undefined || b !== undefined) && a !== b) throw new Error(`Mismatched ${key} in pair ${pair.key}`);
    }
    for (const key of ['enemies', 'props', 'resolution', 'animation', 'visible', 'terrain', 'effects', 'seconds']) {
      const a = pair.baseline.config?.[key], b = pair.candidate.config?.[key];
      if (a !== b) throw new Error(`Mismatched config.${key} in pair ${pair.key}`);
    }
    return pair;
  });
}

function compare(pairs, get) {
  const samples = pairs.map(({ block, case: caseIndex, key, baseline, candidate }) => {
    const a = get(baseline), b = get(candidate);
    return { block, case: caseIndex, key, baseline: a, candidate: b,
      delta: finite(a) && finite(b) ? b - a : null,
      deltaPercent: finite(a) && finite(b) && a > 0 ? (b - a) * 100 / a : null };
  });
  const comparable = samples.filter(row => row.delta !== null);
  const deltas = comparable.flatMap(row => row.deltaPercent ?? []);
  return {
    baselineMedian: median(comparable.map(row => row.baseline)),
    candidateMedian: median(comparable.map(row => row.candidate)),
    pairedDeltaMedian: median(comparable.map(row => row.delta)),
    pairedDeltaPercentMedian: median(deltas),
    wins: comparable.filter(row => row.delta < 0).length,
    comparableBlocks: comparable.length,
    scheduledBlocks: samples.length,
    samples,
  };
}

function target(metric) {
  const reduction = metric.pairedDeltaPercentMedian;
  const hit = reduction === null ? null : reduction <= -25;
  return { ...metric, reductionTargetPercent: 25, hit,
    status: reduction === null ? 'UNAVAILABLE' : !hit ? 'BELOW_TARGET'
      : metric.comparableBlocks >= 7 && metric.wins >= 5 ? 'CONFIRMED' : 'SCREENING_ONLY' };
}

const isS3 = row => !row.config || (row.config.enemies === 1000 && row.config.props === 10000 &&
  row.config.resolution === 1440 && row.config.animation === 'partial' &&
  row.config.visible === 25 && row.config.terrain === 'mass');
const perSecond = (numerator, elapsedMs) => finite(numerator) && finite(elapsedMs) && elapsedMs > 0
  ? numerator * 1000 / elapsedMs : null;

function transportCost(row) {
  const observed = row.snapshotTransport?.observedSynchronousMs;
  if (finite(observed)) return perSecond(observed, row.elapsedMs);
  if (finite(observed?.total)) return perSecond(observed.total, row.elapsedMs);
  const phaseNames = ['encode', 'enqueue', 'decode'];
  if (phaseNames.every(name => finite(observed?.[name])))
    return perSecond(phaseNames.reduce((sum, name) => sum + observed[name], 0), row.elapsedMs);
  // Archive structured clone posts the constructed snapshot object, with no explicit codec.
  const enqueue = row.stageIv?.transport?.enqueueMs;
  if (row.variant === baselineId && (!row.snapshotTransport || row.snapshotTransport.actual === 'clone'))
    return perSecond(enqueue, row.elapsedMs);
  return null;
}
function allocationRate(row) {
  return perSecond(row.allocationSampling?.sampledBytes ?? row.sampledAllocationBytes,
    row.allocationSampling?.durationMs ?? row.allocationSamplingDurationMs ?? row.profileWindowMs ?? row.elapsedMs);
}
function capacity(row) {
  const domains = row.domains;
  const values = ['geometryCpuBytes', 'standalonePoseBytes', 'explicitTransportBytes', 'logicalWebglBufferBytes']
    .map(key => metric(domains, key));
  return values.every(finite) ? values.reduce((sum, bytes) => sum + bytes, 0) : null;
}

const transportPairs = matchingRows(records.transport, isS3);
const allocationPairs = matchingRows(records.allocations, isS3);
const memoryPairs = matchingRows(records.retained, row => row.observedTick === 420 && row.scopeId);
const targets = {
  transportCpuMsPerSecond: target(compare(transportPairs, transportCost)),
  allocationSamplingBytesPerSecond: target(compare(allocationPairs, allocationRate)),
  observedEngineOwnedCapacityBytes: target(compare(memoryPairs, capacity)),
};
const measuredTargets = Object.values(targets).filter(item => item.hit !== null);
const passingTargets = measuredTargets.filter(item => item.hit).length;
const confirmedTargets = measuredTargets.filter(item => item.status === 'CONFIRMED').length;
const s3Metrics = {
  inputs: inputFiles,
  sourceContracts: {
    archivedClone: 'Zero explicit JavaScript encode/decode by protocol. The measured postMessage call remains counted.',
    allocationDuration: 'Sampling duration preferred. Whole measurement elapsedMs is a disclosed proxy when sampling timestamps are absent.',
    memory: 'Unique CPU Geometry payload, distinct packed pose stores and explicit transport capacity plus logical live WebGL buffer API capacity. Matrix aliases are excluded from the sum.',
    excluded: ['browser-native structured clone internals', 'queue delivery latency', 'GPU driver and physical VRAM', 'textures and render target capacity', 'JS snapshot object graphs'],
  },
  targets, targetsMeasured: measuredTargets.length, passingTargets, confirmedTargets,
  stageTarget: confirmedTargets >= 2 ? 'CONFIRMED' : passingTargets >= 2 ? 'SCREENING_ONLY'
    : measuredTargets.length === 3 ? 'BELOW_TARGET' : 'INCONCLUSIVE',
  memoryDomains: Object.fromEntries(['geometryCpuBytes', 'standalonePoseBytes', 'matrixAliasBytes',
    'explicitTransportBytes', 'logicalWebglBufferBytes'].map(key => [key, compare(memoryPairs, row => metric(row.domains, key))])),
  allocationDenominators: allocationPairs.map(({ key, baseline, candidate }) => ({
    key, baseline: baseline.allocationSampling?.durationMs !== undefined || baseline.allocationSamplingDurationMs !== undefined || baseline.profileWindowMs !== undefined
      ? 'samplingDuration' : 'elapsedWindowProxy',
    candidate: candidate.allocationSampling?.durationMs !== undefined || candidate.allocationSamplingDurationMs !== undefined || candidate.profileWindowMs !== undefined
      ? 'samplingDuration' : 'elapsedWindowProxy',
  })),
};

const screenSummary = { source: inputFiles.screen, fixedInputSource: inputFiles.input, cases: {} };
const frameMetrics = {
  frameP50Ms: row => metric(row.frame, 'p50'), frameP95Ms: row => metric(row.frame, 'p95'),
  frameP99Ms: row => metric(row.frame, 'p99'), cpuP95Ms: row => metric(row.cpu, 'p95'),
  gpuP95Ms: row => metric(row.gpu, 'p95'), firstFrameMs: row => metric(row, 'navToFirstFrameMs'),
  snapshotAgeP95Ms: row => metric(row.stageIv?.transport?.snapshotAgeMs, 'p95'),
  drawCalls: row => metric(row.scene, 'drawCalls'), simulatedTicks: row => metric(row, 'simulatedTicks'),
  skippedTicks: row => metric(row, 'skippedTicks'),
};
const screenPairs = matchingRows(records.screen);
for (const count of [100, 300, 1000]) {
  const pairs = screenPairs.filter(pair => pair.baseline.config?.enemies === count);
  const samples = Object.fromEntries(Object.entries(frameMetrics).map(([name, get]) => [name, compare(pairs, get)]));
  screenSummary.cases[`S${[100, 300, 1000].indexOf(count) + 1}`] = {
    enemies: count, ...samples, rawConfig: pairs[0]?.baseline.config ?? null,
    cleanGuard: {
      frameP95: samples.frameP95Ms.pairedDeltaPercentMedian === null ? null
        : samples.frameP95Ms.pairedDeltaPercentMedian <= 5 && samples.frameP95Ms.candidateMedian <=
          Math.max(samples.frameP95Ms.baselineMedian * 1.05, { 100: 8.33, 300: 16.67, 1000: 33.33 }[count]) &&
          (samples.frameP95Ms.baselineMedian > { 100: 8.33, 300: 16.67, 1000: 33.33 }[count] ||
            samples.frameP95Ms.candidateMedian <= { 100: 8.33, 300: 16.67, 1000: 33.33 }[count]),
      frameP99: samples.frameP99Ms.pairedDeltaPercentMedian === null ? null : samples.frameP99Ms.pairedDeltaPercentMedian <= 10,
      firstFrame: samples.firstFrameMs.pairedDeltaPercentMedian === null ? null : samples.firstFrameMs.pairedDeltaPercentMedian <= 10,
    },
  };
}
screenSummary.fixedInput = records.input?.json.fixedInput ?? null;

function soakRow(artifact) {
  const rows = rowsOf(artifact);
  const row = rows.find(item => item.config?.seconds === 1800) ?? rows[0];
  if (!row) return null;
  return { revision: artifact.json.variants?.find(entry => entry.id === row.variant)?.manifest?.revision ?? null,
    fixture: row.dungeonHash, config: row.config, elapsedMs: metric(row, 'elapsedMs'),
    simulatedTicks: metric(row, 'simulatedTicks'), simulationTick: metric(row, 'simulationTick'),
    skippedTicks: metric(row, 'skippedTicks'), frame: row.frame ?? null, cpu: row.cpu ?? null, gpu: row.gpu ?? null,
    cleanup: row.cleanup ?? null, heapAfterDispose: row.heapAfterDispose ?? null,
    reload: row.reload ?? null, reliableEvents: row.reliableEvents ?? row.stageIv?.transport?.reliableEvents ?? null };
}
const a = soakRow(records['soak-control']), b = soakRow(records['soak-candidate']);
const soakSummary = { controlSource: inputFiles['soak-control'], candidateSource: inputFiles['soak-candidate'],
  control: a, candidate: b,
  fixtureParity: a && b ? a.fixture === b.fixture : null,
  fullWindow: a && b ? [a, b].every(row => finite(row.elapsedMs) && row.elapsedMs >= 1800000) : null,
  noSkippedTicks: a && b && finite(a.skippedTicks) && finite(b.skippedTicks) ? a.skippedTicks === 0 && b.skippedTicks === 0 : null,
};

async function write(name, result) {
  const file = join(out, name);
  if (supplied.some(key => values[key] && resolve(values[key]).toLowerCase() === file.toLowerCase()))
    throw new Error(`Refusing to overwrite input ${file}`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(result, null, 2) + '\n');
}
await write('s3-metrics-summary.json', s3Metrics);
if (records.screen || records.input) await write('s1-s3-summary.json', screenSummary);
if (a || b) await write('soak-summary.json', soakSummary);
