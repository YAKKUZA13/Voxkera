import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { createGrouping } from './grouping.mjs';
import { caps, gate, inputTicks, mainCases, oracleCases, profileCases, variants } from './protocol.mjs';
import { caseTrajectory } from './trajectory.mjs';

const modes = ['calibration', 'oracle', 'primary', 'counts', 'profile'];
const options = Object.fromEntries([...modes, 'output', 'interrupted', 'bundle', 'archived-launcher'].map(name => [name, { type: 'string' }]));
const paths = parseArgs({ options }).values;
assert.ok([...modes, 'output'].every(name => paths[name]), 'Pass --calibration --oracle --primary --counts --profile and --output');

function distribution(values) {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { n: sorted.length, p50: at(.5), p95: at(.95), p99: at(.99), max: at(1) };
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function equalClose(actual, expected) {
  if (Number.isFinite(actual) && Number.isFinite(expected)) assert.ok(Math.abs(actual - expected) < .000001);
  else assert.equal(actual, expected);
}

function rasterComparison(reference, actual, limits) {
  assert.equal(actual.width, reference.width);
  assert.equal(actual.height, reference.height);
  const base = Buffer.from(reference.rgba, 'base64'), next = Buffer.from(actual.rgba, 'base64');
  assert.equal(base.length, reference.width * reference.height * 4);
  assert.equal(next.length, base.length);
  let foregroundPixels = 0, mismatchedPixels = 0, maximum = 0;
  for (let offset = 0; offset < base.length; offset += 4) {
    let nonBackground = false, difference = 0;
    for (let channel = 0; channel < 3; channel++) {
      const index = offset + channel;
      nonBackground ||= base[index] !== base[channel] || next[index] !== base[channel];
      difference = Math.max(difference, Math.abs(base[index] - next[index]));
    }
    if (!nonBackground) continue;
    foregroundPixels++;
    maximum = Math.max(maximum, difference);
    if (difference > limits.rasterRgbChannelTolerance) mismatchedPixels++;
  }
  assert.ok(foregroundPixels);
  return { foregroundPixels, mismatchedPixels, fraction: mismatchedPixels / foregroundPixels, maximum };
}

function verifyPick(reference, result) {
  assert.equal(result?.id ?? null, reference?.id ?? null);
  if (reference) assert.ok(Math.abs(result.z - reference.z) <= gate.pickDepthTolerance);
}

function verifyTrial(row, config) {
  assert.equal(row.revision, config.revision);
  assert.equal(row.environmentId, config.environmentId);
  if (config.calibration[row.scenario].caseDigest) assert.equal(row.caseDigest, config.calibration[row.scenario].caseDigest);
  assert.equal(row.seed, config.cases.find(spec => spec.id === row.scenario).seed);
  if (row.outcome !== 'completed') {
    assert.ok(['failed', 'unsupported', 'timeout'].includes(row.outcome));
    assert.ok(row.reason);
    assert.equal(row.correctness?.passed ?? null, row.outcome === 'unsupported' ? null : false);
    return;
  }
  assert.ok(row.correctness.passed);
  const { details, metrics } = row;
  const { raw, input, gpu } = details;
  assert.equal(raw.length, config.frames);
  assert.deepEqual(details.cleanup, details.initial);
  assert.equal(details.capabilities.webglVersion, 2);
  assert.ok(details.cold.firstRenderableFrameMs > 0);
  if (config.mode !== 'calibration') {
    assert.ok(details.babylonWarmDraws > 0);
    assert.equal(details.memory.logicalGeometryBytes, details.memory.logicalVertexBytes + details.memory.logicalIndexBytes);
    assert.ok(details.memory.logicalVertexBytes > 0 && details.memory.logicalIndexBytes > 0);
  }
  if (row.instrumentation === 'off') {
    assert.equal(details.cold.firstDrawObservedMs, null);
    assert.equal(details.resources.glBytes, null);
    for (const frame of raw) assert.ok(frame.drawCalls === undefined && frame.uploadBytes === undefined);
  } else {
    assert.ok(details.cold.firstDrawObservedMs > 0);
    assert.ok(details.resources.glBytes > 0);
  }
  for (const [tick, frame] of raw.entries()) {
    assert.equal(frame.tick, tick);
    assert.ok(frame.drawPhaseMs >= 0 && frame.poseMs >= 0 && frame.updateMs >= 0 && frame.intervalMs > 0);
    assert.ok(frame.start <= frame.renderedStart && frame.renderedStart <= frame.end);
    equalClose(frame.cpuRenderMs, frame.end - frame.renderedStart);
    if (tick > 0) equalClose(frame.intervalMs, frame.start - raw[tick - 1].start);
    if (row.instrumentation === 'on') assert.ok(frame.uploadBytes >= frame.dirtyUploadBytes, 'GL dirty bytes were lost');
  }
  for (const event of input) {
    assert.ok(event.handledAt <= event.finishedAt);
    if (Number.isFinite(event.frameAt)) assert.ok(event.finishedAt <= event.frameAt);
    if (config.mode !== 'calibration') {
      assert.equal(event.trusted, true);
      assert.ok(inputTicks.includes(event.scheduledTick));
    }
  }
  const series = {
    drawPhaseMs: raw.map(frame => frame.drawPhaseMs), cpuRenderMs: raw.map(frame => frame.cpuRenderMs),
    frameIntervalMs: raw.map(frame => frame.intervalMs), updateMs: raw.map(frame => frame.updateMs),
    frameWorkMs: raw.map(frame => frame.updateMs + frame.cpuRenderMs), drawCalls: raw.map(frame => frame.drawCalls),
    submittedIndices: raw.map(frame => frame.submittedIndices), uploadBytes: raw.map(frame => frame.uploadBytes),
    residentBytes: raw.map(frame => frame.residentBytes), gpuMs: gpu.samples.map(sample => sample.gpuMs),
    inputToFrameMs: input.filter(event => Number.isFinite(event.frameAt)).map(event => event.frameAt - event.eventAt),
    inputToHandlerMs: input.map(event => event.handledAt - event.eventAt), pickingMs: input.map(event => event.finishedAt - event.handledAt),
  };
  for (const [name, values] of Object.entries(series)) if (name in metrics) assert.deepEqual(metrics[name], distribution(values), name);
  if (config.mode !== 'calibration') {
    assert.equal(metrics.frameBudgetMisses, raw.filter(frame => frame.intervalMs > gate.frameBudgetMs).length);
    assert.deepEqual(details.issued.map(event => event.scheduledTick), inputTicks.filter(tick => tick < config.frames));
    assert.deepEqual(metrics.inputDelivery, { issued: details.issued.length, trusted: input.length, framed: series.inputToFrameMs.length });
  }
}

function open(mode) {
  const path = paths[mode];
  const read = name => JSON.parse(readFileSync(join(path, name + '.json'), 'utf8'));
  const config = read('config'), environment = read('environment'), summary = read('summary');
  const rawGzip = readFileSync(join(path, 'trials.ndjson.gz'));
  const lines = gunzipSync(rawGzip).toString('utf8').trimEnd().split('\n');
  const rows = lines.map(JSON.parse);
  assert.equal(config.mode, mode);
  assert.equal(summary.mode, mode);
  assert.equal(summary.revision, config.revision);
  assert.equal(config.environmentId, environment.environmentId);
  assert.equal(environment.softwareRenderer, false);
  for (const spec of config.cases.filter(spec => config.calibration[spec.id].caseDigest)) {
    const trajectory = caseTrajectory(spec, { frames: config.frames, viewport: environment.viewport, sourceHash: config.owlSource.sha256 });
    assert.deepEqual(config.calibration[spec.id], trajectory, 'Trace mismatch for ' + spec.id);
  }
  assert.equal(new Set(rows.map(row => [row.scenario, row.variant, row.block, row.instrumentation].join('/'))).size, rows.length);
  assert.equal(summary.offered, rows.length);
  assert.equal(summary.valid, rows.filter(row => row.outcome === 'completed').length);
  for (const row of rows) {
    try { verifyTrial(row, config); }
    catch (error) { throw new Error([mode, row.scenario, row.variant, row.block, row.instrumentation].join('/'), { cause: error }); }
  }
  const complete = rows.filter(row => row.outcome === 'completed').length;
  const unsupported = rows.filter(row => row.outcome === 'unsupported').length;
  const failed = rows.length - complete - unsupported;
  return { config, environment, summary, rows, lines, status: { complete, unsupported, failed, rawSha256: sha256(rawGzip) } };
}

const runs = Object.fromEntries(modes.map(mode => [mode, open(mode)]));
const { calibration, oracle, primary, counts, profile } = runs;
assert.equal(calibration.status.complete, 30);
const counterPolicy = calibration.config.counterCalibration;
const cut = Object.entries(counterPolicy.strata).every(([scenario, variants]) => variants.every(variant => {
  return Array.from({ length: counterPolicy.blocks }, (_, index) => index + 1).every(block => {
    const arms = calibration.rows.filter(row => row.scenario === scenario && row.variant === variant && row.block === block);
    const on = arms.find(row => row.instrumentation === 'on'), off = arms.find(row => row.instrumentation === 'off');
    assert.ok(on && off, 'Missing counter calibration pair');
    return ['drawPhaseMs', 'frameIntervalMs'].every(metric => {
      const newValue = on.metrics[metric].p95, oldValue = off.metrics[metric].p95;
      return oldValue >= counterPolicy.clockResolutionMs && Math.abs((newValue - oldValue) / oldValue) <= counterPolicy.maximumRelativeP95Difference;
    });
  });
}));
assert.equal(calibration.summary.counterNoiseGate, cut);
assert.equal(primary.config.instrumentation, 'off');
assert.equal(primary.config.blocks, gate.minimumPairs);
assert.equal(primary.config.frames, 48);
assert.deepEqual(primary.config.cases, mainCases);
assert.deepEqual(counts.config.cases, mainCases);
assert.deepEqual(primary.config.variants, variants);
assert.deepEqual(counts.config.variants, variants);
assert.deepEqual(oracle.config.cases, oracleCases);
assert.deepEqual(profile.config.cases.map(spec => spec.id), mainCases.map(spec => spec.id).filter(id => profileCases.includes(id)));
for (const run of [oracle, primary, counts, profile]) {
  assert.equal(run.config.revision, primary.config.revision);
  assert.equal(run.environment.gpuRenderer, primary.environment.gpuRenderer);
  assert.deepEqual(run.config.resolver, primary.config.resolver);
  assert.deepEqual(run.config.dependencies, primary.config.dependencies);
  assert.deepEqual(run.config.bundle, primary.config.bundle);
  for (const spec of run.config.cases) for (const variant of run.config.variants) {
    assert.equal(run.rows.filter(row => row.scenario === spec.id && row.variant === variant).length, run.config.blocks);
  }
}
for (const run of [counts, profile]) {
  assert.equal(run.config.frames, primary.config.frames);
  assert.equal(run.config.environmentId, primary.config.environmentId);
  for (const [id, value] of Object.entries(run.config.calibration)) {
    assert.equal(value.caseDigest, primary.config.calibration[id].caseDigest);
  }
}

const rotate = (items, block) => [...items.slice((block - 1) % items.length), ...items.slice(0, (block - 1) % items.length)];
const trialKey = row => ({ block: row.block, scenario: row.scenario, variant: row.variant });
function witnessOrder(run) {
  return Array.from({ length: run.config.blocks }, (_, offset) => {
    const block = offset + 1;
    const cases = rotate(run.config.cases.map(item => item.id), block);
    const variants = rotate(run.config.variants, block);
    const trials = run.rows.filter(row => row.block === block);
    assert.deepEqual(trials.map(trialKey), cases.flatMap(scenario => variants.map(variant => ({ block, scenario, variant }))));
    return { block, cases, variants, trials: trials.length, trialWallMs: trials.reduce((total, row) => total + row.trialWallMs, 0) };
  });
}
const execution = { primary: witnessOrder(primary), counts: witnessOrder(counts), profile: witnessOrder(profile) };
if (paths.bundle) {
  for (const [file, hash] of Object.entries(primary.config.bundle)) {
    assert.equal(sha256(readFileSync(join(paths.bundle, file.replaceAll('\\', '/')))), hash, 'Saved Vite bundle: ' + file);
  }
}

const recoveryPath = join(paths.primary, 'recovery.json');
if (existsSync(recoveryPath)) {
  assert.ok(paths.interrupted && paths['archived-launcher'], 'Recovery requires --interrupted and --archived-launcher');
  const recovery = JSON.parse(readFileSync(recoveryPath));
  const oldGzip = readFileSync(join(paths.interrupted, 'trials.ndjson.gz'));
  const oldRaw = gunzipSync(oldGzip);
  const oldLines = oldRaw.toString('utf8').trimEnd().split('\n');
  assert.equal(sha256(oldRaw), recovery.rawSha256);
  assert.equal(sha256(readFileSync(paths['archived-launcher'])), recovery.archivedLauncherSha256);
  assert.equal(oldLines.length, recovery.priorRows);
  assert.deepEqual(oldLines.map(line => trialKey(JSON.parse(line))), primary.rows.slice(0, oldLines.length).map(trialKey));
  assert.deepEqual(primary.lines.slice(0, recovery.retained), oldLines.slice(0, recovery.retained));
  assert.deepEqual(recovery.omitted, oldLines.slice(recovery.retained).map(line => trialKey(JSON.parse(line))));
  assert.deepEqual(recovery.resumedSchedule, primary.rows.slice(recovery.retained).map(trialKey));
  assert.ok(primary.rows.slice(recovery.retained).every(row => row.processSegment === 'resumed'));
  assert.equal(recovery.gapMs, Date.parse(recovery.startedAtUtc) - Date.parse(recovery.endedAtUtc));
  for (const spec of primary.config.cases) for (let block = 1; block <= primary.config.blocks; block++) {
    const segments = new Set(primary.rows.filter(row => row.scenario === spec.id && row.block === block)
      .map(row => row.processSegment ?? 'original'));
    assert.equal(segments.size, 1, 'Pair spans browser process restart');
  }
  execution.recovery = { priorRows: oldLines.length, retained: recovery.retained, omitted: recovery.omitted, resumed: recovery.resumedSchedule,
    gapMs: recovery.gapMs, browserProcess: recovery.browserProcess, originalRawSha256: recovery.rawSha256, originalGzipSha256: sha256(oldGzip) };
}

const correctness = [];
for (const spec of oracleCases) {
  const relevant = oracle.rows.filter(row => row.scenario === spec.id && row.outcome === 'completed');
  const reference = relevant.find(row => row.variant === (spec.geometryCount === 1 ? 'stock' : 'mesh'));
  assert.ok(reference, spec.id + ' raster reference');
  const images = result => [...result.oracle.map(capture => capture.raster), ...(result.lifecycle?.replacements.map(entry => entry.raster) ?? [])];
  const referenceRasters = images(reference.details);
  for (const row of relevant) {
    const { details } = row;
    for (const capture of details.oracle) for (const probe of capture.probes) verifyPick(probe.expected, probe.actual);
    const lifecycle = details.lifecycle;
    if (spec.overlap) {
      assert.equal(lifecycle.removedId, 1);
      verifyPick(lifecycle.expectedAbsent, lifecycle.absent);
      verifyPick(lifecycle.initialHit, lifecycle.restored);
      assert.deepEqual(lifecycle.replacements.map(entry => entry.generation), [1, 2]);
      let previousRaster = lifecycle.restoredRaster;
      for (const { hit, released, uniformBuffers, raster } of lifecycle.replacements) {
        verifyPick(lifecycle.initialHit, hit);
        assert.deepEqual(Object.keys(uniformBuffers).sort(), ['light', 'scene']);
        const sceneBytes = Object.values(uniformBuffers).reduce((sum, buffer) => {
          assert.ok(buffer.sameBuffer && buffer.bytes > 0);
          return sum + buffer.bytes;
        }, 0);
        assert.deepEqual(released, { ...details.initial, glBytes: details.initial.glBytes + sceneBytes });
        assert.ok(rasterComparison(previousRaster, raster, gate).fraction > gate.rasterMismatchFraction);
        previousRaster = raster;
      }
    }
    const rasters = images(details).map((raster, index) => rasterComparison(referenceRasters[index], raster, gate));
    assert.deepEqual(row.correctness.raster, rasters);
    assert.ok(rasters.every(raster => raster.fraction <= gate.rasterMismatchFraction));
    correctness.push({ scenario: spec.id, variant: row.variant, rasters, picks: details.oracle.reduce((sum, item) => sum + item.probes.length, 0),
      lifecycle: lifecycle ? { rebuildMs: lifecycle.rebuildMs, replacementMaterial: lifecycle.replacementMaterial, removedId: lifecycle.removedId,
        releases: lifecycle.replacements.map(({ generation, released, uniformBuffers }) => ({ generation, released, uniformBuffers })) } : null });
  }
}

function effects(base, candidates, key) {
  const pairs = candidates.flatMap(candidate => {
    const match = base.find(item => item.block === candidate.block);
    const from = match?.metrics[key].p95, to = candidate.metrics[key].p95;
    return from > 0 && to > 0 ? [{ block: candidate.block, from, to, ratio: from / to }] : [];
  });
  const ratios = pairs.map(pair => pair.ratio);
  return { ...distribution(ratios), min: ratios.length ? Math.min(...ratios) : null, won: ratios.filter(ratio => ratio > 1).length, pairs };
}

function completed(run, scenario, variant) {
  return run.rows.filter(row => row.scenario === scenario && row.variant === variant && row.outcome === 'completed');
}

const matrix = mainCases.flatMap(spec => variants.map(variant => {
  const baseline = spec.geometryCount === 1 ? 'stock' : 'instance';
  const expected = primary.rows.filter(row => row.scenario === spec.id && row.variant === variant);
  const candidates = completed(primary, spec.id, variant), base = completed(primary, spec.id, baseline);
  const native = spec.geometryCount === 1 ? completed(primary, spec.id, 'instance') : null;
  const counterTrial = completed(counts, spec.id, variant)[0], gpuTrial = completed(profile, spec.id, variant)[0];
  const measuredInputs = candidates.flatMap(row => row.details.input.filter(event => Number.isFinite(event.frameAt)));
  const fullyDelivered = rows => rows.every(row => {
    const delivery = row.metrics.inputDelivery;
    return delivery.issued === delivery.trusted && delivery.issued === delivery.framed;
  });
  const cpu = effects(base, candidates, 'drawPhaseMs'), frame = effects(base, candidates, 'frameIntervalMs');
  const combined = effects(base, candidates, 'frameWorkMs');
  const pass = (pairs, target) => pairs.n === gate.minimumPairs && pairs.won >= gate.minimumWinningBlocks && pairs.p50 >= target;
  const localPerformanceGate = pass(cpu, 1 / (1 - gate.cpuDrawPhaseReduction)) || pass(frame, gate.frameP95Ratio);
  const dynamicGuard = spec.update === 0 || (frame.n === gate.minimumPairs && frame.p50 >= 1 && combined.n === gate.minimumPairs && combined.p50 >= 1);
  const memory = counterTrial?.details.memory;
  const counterMetrics = counterTrial?.metrics;
  const logicalBudget = counterMetrics ? memory.logicalGeometryBytes <= caps.logicalGeometryBytes && memory.logicalInstanceBytes <= caps.instanceBytes &&
    memory.stagingBytes + counterTrial.details.readyInputsBytes <= caps.stagingBytes &&
    counterTrial.details.raw.every(raw => raw.dirtyUploadBytes <= caps.maxDirtyFrameBytes) : null;
  const oracleScenario = spec.motion === 'teleport' ? 'oracle-teleport' : spec.update === 0 ? 'oracle-static' :
    spec.geometryCount === 1 ? 'oracle-dirty-stock' : 'oracle-dirty';
  const oracleCoverage = correctness.some(row => row.variant === variant && row.scenario === oracleScenario);
  const outcome = candidates.length === expected.length ? 'complete' : candidates.length ? 'partial' : expected[0]?.outcome;
  return { id: spec.id, variant, baseline, outcome, samples: candidates.length,
    failureReasons: [...new Set(expected.filter(row => row.reason).map(row => row.reason))], workload: spec,
    visibility: primary.config.calibration[spec.id].realized, caseDigest: primary.config.calibration[spec.id].caseDigest,
    effects: { cpu, frame, combined }, localPerformanceGate, dynamicGuard, logicalBudget, oracleCoverage,
    secondaryAgainstNative: native ? { cpu: effects(native, candidates, 'drawPhaseMs'), frame: effects(native, candidates, 'frameIntervalMs') } : null,
    localGate: variant !== baseline && localPerformanceGate && dynamicGuard && logicalBudget && oracleCoverage && oracle.status.failed === 0,
    timing: Object.fromEntries(['drawPhaseMs', 'cpuRenderMs', 'frameWorkMs', 'frameIntervalMs', 'updateMs', 'pickingMs'].map(name => [name, {
      pooled: distribution(name === 'pickingMs' ? candidates.flatMap(row => row.details.input.map(event => event.finishedAt - event.handledAt)) :
        candidates.flatMap(row => row.details.raw.map(raw => name === 'frameWorkMs' ? raw.updateMs + raw.cpuRenderMs : raw[name]))),
      blockP95: distribution(candidates.map(row => row.metrics[name].p95)),
    }])),
    input: { complete: fullyDelivered(candidates) && fullyDelivered(base), issued: candidates.reduce((sum, row) => sum + row.metrics.inputDelivery.issued, 0),
      latencyMs: distribution(measuredInputs.map(event => event.frameAt - event.eventAt)),
      handlerMs: distribution(measuredInputs.map(event => event.handledAt - event.eventAt)) },
    budgetMisses: { count: candidates.reduce((sum, row) => sum + row.metrics.frameBudgetMisses, 0),
      frames: candidates.reduce((sum, row) => sum + row.metrics.frameIntervalMs.n, 0) },
    resources: counterTrial ? { ...memory, readyInputsBytes: counterTrial.details.readyInputsBytes,
      knownStagingAndReadyBytes: memory.stagingBytes + counterTrial.details.readyInputsBytes,
      glLogicalBytes: counterMetrics.residentBytes, drawsPerFrame: counterMetrics.drawCalls, submittedIndices: counterMetrics.submittedIndices,
      submittedTriangles: distribution(counterTrial.details.raw.map(raw => raw.submittedIndices / 3)),
      uploadedBytes: counterMetrics.uploadBytes, dirtyBytes: distribution(counterTrial.details.raw.map(raw => raw.dirtyUploadBytes)),
      linkedPrograms: counterMetrics.linkedPrograms } : null,
    resourceAvailability: counterTrial ? 'logical-measurement' : 'unsupported-or-counter-trial-incomplete',
    gpu: gpuTrial ? { samples: gpuTrial.metrics.gpuMs, supported: gpuTrial.details.gpu.supported, disjoint: gpuTrial.details.gpu.disjoint,
      unresolved: gpuTrial.details.gpu.unresolved, saturated: gpuTrial.details.gpu.saturated } : null,
    gpuAvailability: gpuTrial ? gpuTrial.metrics.gpuMs.n > 0 ? 'timer-query' : gpuTrial.details.gpu.supported ? 'no-resolved-queries' :
      'missing-extension' : profileCases.includes(spec.id) ? 'unsupported-or-profile-trial-incomplete' : 'outside-profile-sample',
    cold: { setupMs: distribution(candidates.map(row => row.metrics.layoutBuildMs)), prepareMs: distribution(candidates.map(row => row.metrics.prepareMs)),
      rebuildMs: distribution(candidates.map(row => row.metrics.rebuildMs)),
      firstRenderableMs: distribution(candidates.map(row => row.metrics.firstRenderableFrameMs)),
      firstGlDrawMs: counterMetrics?.firstDrawObservedMs ?? null } };
}));

const grouping = mainCases.map(spec => {
  const data = createGrouping(spec), cohorts = new Map();
  for (const row of data.idsByRow.keys()) {
    const cohort = `${data.groupByRow[row]}/${data.zoneByRow[row]}`;
    cohorts.set(cohort, (cohorts.get(cohort) ?? 0) + 1);
  }
  const repeated = [...cohorts.values()].filter(size => size >= caps.hybridMinimumRepeat);
  const thinRows = repeated.reduce((sum, size) => sum + size, 0);
  return { id: spec.id, instanceCohorts: data.groupOffsets.reduce((count, offset, index) =>
    index > 0 && offset > data.groupOffsets[index - 1] ? count + 1 : count, 0), hybridCohorts: repeated.length,
    hybridThinRows: thinRows, hybridMergedRows: data.count - thinRows };
});

const analysis = { revision: primary.config.revision, environment: primary.environment, gate, caps,
  coverage: Object.fromEntries(modes.map(mode => [mode, runs[mode].status])),
  counterCut: calibration.summary.counterNoiseGate, correctness, execution, grouping, matrix,
  systemIntegration: { status: 'not-run', checks: ['H27 mixed workload', 'H31 admission', 'public fallback and rollback'] } };
mkdirSync(dirname(paths.output), { recursive: true });
writeFileSync(paths.output, JSON.stringify(analysis, null, 2) + '\n');
console.log(`H29 verified ${modes.map(mode => `${mode} ${runs[mode].status.complete}/${runs[mode].rows.length}`).join(', ')}`);
