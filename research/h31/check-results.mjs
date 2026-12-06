import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { distribution, verifyEvents } from './oracle.mjs';

const directories = process.argv.slice(2);
assert.ok(directories.length, 'Pass one or more H31 result directories');
const read = (directory, file) => JSON.parse(readFileSync(join(directory, file + '.json'), 'utf8'));
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const findings = [];
for (const directory of directories) {
  const config = read(directory, 'config'), environment = read(directory, 'environment'), summary = read(directory, 'summary');
  const virtual = config.mode === undefined, expectedMode = config.mode ?? 'controlled';
  const lines = createInterface({ input: createReadStream(join(directory, 'trials.ndjson.gz')).pipe(createGunzip()), crlfDelay: Infinity });
  const series = new Map(), aggregate = { completed: 0, failed: 0, jobs: 0, published: 0, inputAttempted: 0,
    inputConfirmed: 0, inputDuringWork: 0 };
  for await (const line of lines) {
    if (!line) continue;
    const row = JSON.parse(line);
    assert.equal(row.revision, config.revision);
    assert.equal(row.environmentId, environment.environmentId);
    const offered = row.details?.offered ?? row.offered;
    assert.equal(row.traceId, digest(offered), 'Trace digest mismatch');
    // Frozen H31 fixtures use one unique ID per offered attempt in each replay.
    // The generation remains a separate publication guard and part of result equality.
    assert.equal(new Set(offered.map(job => job.id)).size, offered.length, 'Duplicate ID within replay');
    if (row.outcome !== 'completed') {
      assert.equal(row.correctness.passed, false);
      assert.equal(typeof row.error, 'string');
      aggregate.failed++;
      continue;
    }

    const details = virtual ? row : row.details;
    const isMulti = row.variant === 'multi-resource';
    const caps = virtual ? config.caps : config.limits;
    const proof = verifyEvents(details.events, offered, { maxActive: caps.maxActive,
      ...(!virtual && row.variant === 'actual' ? { publicBaseline: true } : {}),
      ...(isMulti ? { readySlots: caps.readySlots, readyBytes: caps.readyBytes } : {}) });
    assert.deepEqual(proof, row.correctness, 'Persisted proof differs from replay');
    assert.equal(row.metrics.offered, proof.jobs);
    assert.equal((row.metrics.published ?? 0), proof.published);
    if (!virtual && ['primary', 'endurance'].includes(expectedMode)) {
      const byId = new Map(offered.map(job => [job.id, job]));
      for (const event of details.events) if (event.kind === 'published') {
        const job = byId.get(event.jobId);
        assert.deepEqual(event.shape, details.calibration[job.source === 0 ? 0 : 1].shape);
      }
      const impacts = details.inputs.filter(input => Number.isFinite(input.frameAt));
      const activeImpacts = impacts.filter(input => input.duringWork);
      assert.equal(details.durationMs, details.settledAt - details.started);
      assert.equal(row.metrics.durationMs, details.durationMs);
      assert.ok(details.lastObservedFrameAt >= Math.max(details.settledAt, details.started + details.inputWindowMs));
      assert.deepEqual(details.frames, details.frameBoundaries.filter(boundary => boundary.from !== null &&
        boundary.to >= details.started && boundary.from < details.settledAt).map(boundary => boundary.to - boundary.from));
      assert.equal(row.metrics.fixedInputAttempts, details.inputSent.length);
      for (const event of impacts) assert.ok(event.eventAt <= event.handlerAt && event.handlerAt <= event.frameAt);
      assert.deepEqual(row.metrics.inputToFrameMs, distribution(impacts.map(input => input.frameAt - input.eventAt)));
      assert.deepEqual(row.metrics.inputToHandlerMs, distribution(impacts.map(input => input.handlerAt - input.eventAt)));
      assert.deepEqual(row.metrics.inputDuringWorkToFrameMs, distribution(activeImpacts.map(input => input.frameAt - input.eventAt)));
      assert.deepEqual(row.metrics.frames, distribution(details.frames));
      assert.equal(row.metrics.fixedInputUnconfirmed + impacts.length, details.inputSent.length);
      aggregate.inputAttempted += details.inputSent.length;
      aggregate.inputConfirmed += impacts.length;
      aggregate.inputDuringWork += activeImpacts.length;
    }
    const key = row.scenario + ':' + row.block, group = series.get(key) ?? {};
    assert.equal(group[row.variant], undefined, 'Duplicate trial arm');
    assert.ok(Object.values(group).every(traceId => traceId === row.traceId), 'Unpaired offered sequence');
    group[row.variant] = row.traceId;
    series.set(key, group);
    aggregate.completed++;
    aggregate.jobs += proof.jobs;
    aggregate.published += proof.published;
  }
  assert.equal(aggregate.completed, summary.completed);
  assert.equal(aggregate.completed + aggregate.failed, summary.count ?? summary.offered);
  if (virtual || ['primary', 'smoke'].includes(expectedMode)) {
    assert.ok([...series.values()].every(group => Object.keys(group).length === 4), 'Missing paired variant');
  }
  if (expectedMode === 'endurance') {
    for (const variant of ['actual', config.longCandidate]) {
      const result = read(directory, variant + '-endurance');
      assert.equal(result.outcome, 'completed');
      assert.ok(result.elapsedMs >= config.enduranceMs);
      assert.equal(result.samples[0].cycle, 0);
      assert.ok(result.samples.at(-1).afterForcedGC);
      assert.ok(result.samples.every((sample, index, list) => !index || sample.elapsedMs > list[index - 1].elapsedMs));
    }
  }
  if (!virtual) {
    const cleanup = readFileSync(join(directory, 'cleanup.ndjson'), 'utf8').trim().split(/\r?\n/).map(JSON.parse);
    assert.ok(cleanup.length > 0);
    for (const row of cleanup) {
      assert.ok(row.sceneDisposed && row.meshes + row.materials + row.transformNodes === 0);
      assert.equal(row.pipeline.workersStarted, row.pipeline.workersStopped);
      assert.equal(row.pipeline.active + row.pipeline.waiting + row.pipeline.sourceBytes + row.pipeline.preparedBytes +
        row.pipeline.reservedBytes, 0);
    }
    aggregate.cleanedScenes = cleanup.length;
  }
  findings.push({ directory, mode: expectedMode, ...aggregate, pairedGroups: [...series.values()].filter(group =>
    Object.keys(group).length === (expectedMode === 'endurance' ? 2 : 4)).length });
}
console.log(JSON.stringify({ passed: findings.every(result => result.failed === 0), findings }, null, 2));
if (findings.some(result => result.failed)) process.exitCode = 1;

