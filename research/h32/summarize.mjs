import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { mainScenarios, readbackExcluded, variants as paths } from './campaign.mjs';

const { values } = parseArgs({ options: { results: { type: 'string', default: 'research/h32/results' } } });
const folder = values.results;
const read = file => readFileSync(path.join(folder, file));
const readJson = file => JSON.parse(read(file));
const readRows = file => gunzipSync(read(file)).toString().trim().split('\n').map(line => JSON.parse(line));
const finite = numbers => numbers.filter(Number.isFinite);
const median = values => {
  const sorted = finite(values).sort((a, b) => a - b);
  return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null;
};

function distribution(values) {
  const sorted = finite(values).sort((a, b) => a - b);
  const percentile = fraction => sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
  return { n: sorted.length, p50: median(sorted), p95: percentile(0.95), min: sorted[0] ?? null, max: sorted.at(-1) ?? null };
}

function groupBy(array, key) {
  const entries = new Map();
  for (const value of array) {
    const id = key(value);
    if (!entries.has(id)) entries.set(id, []);
    entries.get(id).push(value);
  }
  return entries;
}

function pair(baseline, candidate, value) {
  const groups = groupBy(candidate, row => row.block);
  const ratios = Array.from(groupBy(baseline, row => row.block), ([block, rows]) => {
    const before = median(rows.map(value));
    const after = median((groups.get(block) ?? []).map(value));
    return { block, before, after, speedup: before > 0 && after > 0 ? before / after : null };
  });
  return {
    n: ratios.filter(row => row.speedup !== null).length,
    speedup: distribution(ratios.map(row => row.speedup)),
    won: ratios.filter(row => row.speedup > 1).length,
    ratios,
  };
}

const fields = ['firstReadyMs', 'completionMs', 'cpuPrepareMs', 'cpuQueueWriteMs', 'cpuEncodeMs', 'readbackWaitMs',
  'cpuReemissionMs', 'gpuRenderQueueMs', 'computeAndRenderQueueMs', 'uploadBytes', 'readbackBytes', 'geometryReadbackBytes',
  'peakGpuLogicalBytes', 'scratchLogicalBytes', 'outputLogicalBytes', 'dispatches', 'drawCalls', 'faces',
  'indexCount', 'vertexCount', 'wasmKernelInvocations', 'wasmKernelMs'];
const resident = 'gpu-resident';
const baseline = 'unit-ts';
const scalar = 'greedy-wasm-scalar';
const greedy = 'greedy-ts';
const rows = readRows('main/trials.ndjson.gz');
const fixed = readRows('fixed/trials.ndjson.gz');
const input = readRows('input/trials.ndjson.gz');
const smoke = readJson('smoke/summary.json');
const firefox = readJson('firefox/summary.json');
const completed = rows.filter(row => row.outcome === 'completed');
const warm = completed.filter(row => row.phase === 'warm');
const statuses = Object.fromEntries(Array.from(groupBy(rows, row => row.outcome), ([status, items]) => [status, items.length]));
const noReadback = completed.filter(row => row.variant === resident).every(row =>
  row.metrics.geometryReadbackBytes === 0 && row.metrics.readbackBytes === 0 && row.metrics.computeAndRenderQueueMs !== null);
const actualWasm = completed.filter(row => row.variant === scalar && row.metrics.wasmKernelInvocations > 0).length;
const correctness = smoke.status === 'completed' && smoke.rows.length >= 23 &&
  smoke.live.publication.drawCalls === 1 && smoke.live.publication.staleDraws === 0 &&
  smoke.live.allocationRejection.fallback.webgl2.status === 'completed' &&
  smoke.loss.drawCalls === 0 && smoke.loss.fallback.webgl2.status === 'completed' &&
  firefox.status === 'unsupported' && firefox.fallback.webgl2.status === 'completed';
const mainConfig = readJson('main/config.json');
const expectedScenarios = mainScenarios.filter(({ id }) => !mainConfig.cases || mainConfig.cases.includes(id));
const expectedRows = expectedScenarios.length * mainConfig.blocks * (mainConfig.repeats + 1) * paths.length;
const observedKeys = new Set(rows.map(({ scenario, block, trial, phase, variant }) =>
  JSON.stringify([scenario, block, trial, phase, variant])));
const unsupportedPlanned = rows.filter(row => row.outcome === 'unsupported').every(row =>
  row.variant === 'gpu-readback-expanded' && readbackExcluded(expectedScenarios.find(scenario => scenario.id === row.scenario)) &&
  row.reason === 'frozen-expanded-readback-budget');
const stableInputs = Array.from(groupBy(rows, row => row.scenario).values()).every(entries => {
  const hashes = [...new Set(entries.map(row => row.inputSha256))];
  return hashes.length === 1 && /^[a-f0-9]{64}$/.test(hashes[0]);
});
const matchingCounts = Array.from(groupBy(warm, row => row.scenario).values()).every(entries => {
  const byVariant = name => entries.filter(row => row.variant === name).map(row => row.metrics.faces);
  return new Set([...byVariant('unit-ts'), ...byVariant('gpu-readback-expanded')]).size <= 1 &&
    new Set([...byVariant('greedy-ts'), ...byVariant('greedy-wasm-scalar')]).size <= 1;
});
const checks = {
  expectedRows, actualRows: rows.length, uniqueRows: observedKeys.size,
  unsupportedPlanned, stableInputs, matchingCounts, residentZeroReadback: noReadback,
};
const validMatrix = rows.length === expectedRows && expectedRows === observedKeys.size &&
  unsupportedPlanned && stableInputs && matchingCounts;

const scenarios = Array.from(groupBy(rows, row => row.scenario), ([id, samples]) => {
  const variants = Object.fromEntries(Array.from(groupBy(samples, row => row.variant), ([name, observations]) => {
    const supported = observations.filter(row => row.outcome === 'completed');
    const steady = supported.filter(row => row.phase === 'warm');
    const cold = supported.filter(row => row.phase === 'cold-job');
    const stages = Object.fromEntries(fields.map(field => [field, distribution(steady.map(row => row.metrics[field]))]));
    return [name, {
      warm: steady.length, cold: cold.length, outcomes: [...new Set(observations.map(row => row.outcome))],
      failed: observations.filter(row => row.outcome === 'failed').length,
      reasons: [...new Set(observations.filter(row => row.reason).map(row => row.reason))],
      coldFirstReadyMs: distribution(cold.map(row => row.metrics.firstReadyMs)),
      stages,
    }];
  }));
  const steady = warm.filter(row => row.scenario === id);
  const matched = steady.filter(row => row.variant === baseline);
  const candidate = steady.filter(row => row.variant === resident);
  const comparisons = Object.fromEntries([baseline, greedy, scalar, 'gpu-readback-expanded'].map(name => {
    const control = steady.filter(row => row.variant === name);
    return [name, {
      firstReady: pair(control, candidate, row => row.metrics.firstReadyMs),
      completion: pair(control, candidate, row => row.metrics.completionMs),
      peakLogicalRatio: pair(candidate, control, row => row.metrics.peakGpuLogicalBytes),
    }];
  }));
  const unitFaces = median(matched.map(row => row.metrics.faces));
  const greedyQuads = median(steady.filter(row => row.variant === greedy).map(row => row.metrics.faces));
  return { id, variants, comparisons, unitFaces, greedyQuads, triangleRatio: greedyQuads > 0 ? unitFaces / greedyQuads : null };
});

const fixedSummary = Array.from(groupBy(fixed, row => row.scenario), ([id, samples]) => ({
  id,
  variants: Object.fromEntries(Array.from(groupBy(samples, row => row.variant), ([name, entries]) => [name, {
    completionMs: distribution(entries.map(row => row.metrics.completionMs)),
    uploadBytes: distribution(entries.map(row => row.metrics.uploadBytes)),
    readbackBytes: distribution(entries.map(row => row.metrics.readbackBytes)),
  }])),
  comparisons: Object.fromEntries(['gpu-fixed', 'gpu-fixed-readback'].map(name => [name,
    pair(samples.filter(row => row.variant === 'ts-fixed'), samples.filter(row => row.variant === name), row => row.metrics.completionMs),
  ])),
}));

const inputSummary = Array.from(groupBy(input, row => row.scenario), ([id, samples]) => ({
  id,
  variants: Object.fromEntries(Array.from(groupBy(samples, row => row.variant), ([name, entries]) => {
    if (entries.some(row => row.input.trusted !== true || row.input.eventAt > row.input.handlerAt)) throw new Error('Invalid input timing');
    return [name, {
      inputToHandlerMs: distribution(entries.map(row => row.input.handlerAt - row.input.eventAt)),
      inputToDrawFenceMs: distribution(entries.map(row => row.input.firstDrawFenceAt === null ? null : row.input.firstDrawFenceAt - row.input.eventAt)),
      rafIntervalsMs: distribution(entries.flatMap(row => row.input.intervals)),
    }];
  })),
}));
const coverage = readJson('main/blocks.json')[0].coverage;
const result = {
  status: statuses, checkedSmokeCases: smoke.rows.length, correctness, noReadback, actualWasm, checks,
  nWarm: warm.length, scenarios, fixedSummary, inputSummary, coverage,
};
const passedExamples = scenarios.filter(row => [baseline, greedy, scalar].every(variant => {
  const pair = row.comparisons[variant].firstReady;
  return pair.n === 7 && pair.won >= 6 && pair.speedup.p50 >= 1.25;
})).map(row => row.id);
const adjacent = [[32, 4, 16], [32, 16, 64], [64, 4, 16]].filter(([side, first, next]) =>
  passedExamples.includes(`mixed-${side}-${first}`) && passedExamples.includes(`mixed-${side}-${next}`));
const decision = {
  question: 'Does physical WebGPU improve first useful ready latency for bounded full 3D terrain batches?',
  hypothesis: 'Fixed face masks and residency can offset geometry CPU work, especially for dense large inputs.',
  baseline: [baseline, greedy, scalar],
  candidate: resident,
  scope: { pairedCases: scenarios.map(row => row.id), adapter: smoke.environment.architecture, browser: smoke.environment.userAgent },
  observedEffect: { firstReadyGateAcrossThreeControls: passedExamples, adjacentLargeBatches: adjacent },
  uncertainty: 'Seven paired blocks per scenario. p95 with n=28 is exploratory. Same host, GPU and browser. Logical bytes are not VRAM.',
  correctness: { passed: correctness && validMatrix, cases: smoke.rows.length, noReadback, checks },
  costs: { budget: '128 MiB logical GPU resources', differentTriangleWork: true, h27Regression: 'not-run' },
  decision: correctness && validMatrix && noReadback && adjacent.length && !statuses.failed ? 'opt-in' : 'inconclusive',
  reason: 'Any opt-in applies to the isolated experimental H32 renderer only. Production requires H27, memory and renderer integration gates.',
  fallback: 'Production greedy TypeScript plus WebGL2 on adapter, capacity, validation or device loss failure; discard stale dependency stamps.',
  remainingQuestions: ['Split GPU and CPU completion in production Worker scheduler', 'Keep greedy merge for highly coherent surfaces',
    'Repeat H27 and verify physical VRAM and input budgets', 'Test a second hardware class'],
};
writeFileSync(path.join(folder, 'summary.json'), JSON.stringify(result, null, 2) + '\n');
writeFileSync(path.join(folder, 'decision.json'), JSON.stringify(decision, null, 2) + '\n');
console.log(JSON.stringify({ statuses, nWarm: warm.length, correctness, noReadback, actualWasm, passedExamples }, null, 2));
