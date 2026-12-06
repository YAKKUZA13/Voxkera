import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';

const sha = value => createHash('sha256').update(value).digest('hex');
const rows = new Set();
const scopes = new Map();
const proofs = new Map();
let passed = 0, failed = 0, verifiedActors = 0, peakReadyCount = 0, peakReadyBytes = 0;
const measuredGenerations = new Set(), heavySteps = [];
const folders = process.argv.slice(2);
assert.ok(folders.length, 'Pass at least one H30 result directory');

for (const folder of folders) {
  const config = JSON.parse(readFileSync(path.join(folder, 'config.json'), 'utf8'));
  const environment = JSON.parse(readFileSync(path.join(folder, 'environment.json'), 'utf8'));
  const gzip = path.join(folder, 'trials.ndjson.gz');
  const raw = path.join(folder, 'trials.ndjson');
  const file = existsSync(gzip) ? createReadStream(gzip).pipe(createGunzip()) : createReadStream(raw);
  for await (const line of createInterface({ input: file, crlfDelay: Infinity })) {
    const row = JSON.parse(line);
    const scope = config.campaign + '/' + row.scenario;
    const key = scope + '/' + row.block + '/' + row.variant;
    assert.ok(!rows.has(key), key + ' appeared twice');
    rows.add(key);
    assert.ok(config.variants.includes(row.variant) && row.block <= config.blocks);
    const fixture = config.scenarios.find(item => item.id === row.scenario);
    assert.ok(fixture);
    assert.equal(row.environmentId, environment.environmentId);
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    const matrix = scopes.get(scope);
    matrix.set(row.variant, (matrix.get(row.variant) ?? 0) + 1);
    if (row.outcome !== 'completed') {
      assert.ok(row.reason);
      failed++;
      continue;
    }
    const result = row.result;
    const committed = new Set();
    const inFlight = new Map();
    const caps = config.protocol.caps;
    let bytes = 0, peakBytes = 0, peakCount = 0;
    for (const [event, id, epoch, leaseId, size, at] of result.trace) {
      assert.equal(epoch, 1);
      measuredGenerations.add(epoch);
      const job = result.jobs[id];
      assert.equal(job.leaseId, leaseId);
      assert.equal(job.bytes, size);
      if (event === 'ready_accepted') {
        assert.ok(!inFlight.has(id) && !committed.has(id));
        assert.equal(at, job.readyAt);
        inFlight.set(id, { size, started: false });
        bytes += size;
        peakBytes = Math.max(peakBytes, bytes);
        peakCount = Math.max(peakCount, inFlight.size);
        assert.ok(bytes <= caps.readyBytes && inFlight.size <= caps.readyCount);
      } else if (event === 'publish_started') {
        assert.ok(inFlight.has(id) && !inFlight.get(id).started);
        assert.equal(at, job.startedAt);
        inFlight.get(id).started = true;
      } else if (event === 'published') {
        assert.ok(inFlight.get(id)?.started);
        assert.equal(at, job.publishedAt);
        bytes -= size;
        inFlight.delete(id);
        committed.add(id);
      } else assert.fail(event);
    }
    assert.equal(committed.size, fixture.count);
    assert.equal(inFlight.size + bytes, 0);
    assert.equal(peakBytes, result.settled.peakBytes);
    assert.equal(peakCount, result.settled.peakCount);
    assert.deepEqual(result.correctness.after, result.correctness.baseline);
    assert.equal(result.correctness.uniqueActors, fixture.count);
    assert.equal(result.correctness.visibleObserved, Math.min(64, fixture.count));
    assert.equal(result.correctness.picked, true);
    for (const { id, position, templateKey, window, offeredAt, templateAt, readyAt, startedAt, publishedAt } of result.jobs) {
      assert.deepEqual(position, result.correctness.actorProofs[id].position);
      assert.equal(templateKey, result.correctness.actorProofs[id].templateKey);
      assert.equal(window, 1 + Math.floor(id / caps.readyCount));
      assert.ok(Math.max(templateAt, offeredAt) <= readyAt && readyAt <= startedAt && startedAt <= publishedAt);
    }
    const proof = sha(JSON.stringify(result.correctness.actorProofs));
    assert.equal(proof, row.correctness.semanticDigest);
    if (!proofs.has(row.scenario)) proofs.set(row.scenario, proof);
    else assert.equal(proofs.get(row.scenario), proof);
    const frames = result.input.filter(event => event.frameAt !== null);
    assert.equal(new Set(frames.map(event => event.frameAt)).size, frames.length);
    assert.equal(row.metrics.offerWindowCoverage.confirmed, frames.length);
    assert.equal(row.metrics.offerWindowCoverage.coalesced, result.input.length - frames.length);
    assert.equal(row.metrics.offerWindowCoverage.offered, row.offered.length);
    assert.equal(row.metrics.offerWindowCoverage.received, result.input.length);
    assert.ok(result.phaseEnded >= Math.max(...result.jobs.map(job => job.publishedAt)));
    if (result.frames[0]?.rafAt !== undefined) {
      const first = result.frames.find(frame => frame.previousVisibleAt <= result.phaseStarted && frame.at >= result.phaseStarted);
      assert.ok(first?.previousRafAt <= result.phaseStarted);
      assert.ok(result.frames.some(frame => frame.previousVisibleAt <= result.phaseEnded && frame.at >= result.phaseEnded));
      const overlapping = result.frames.filter(frame => frame.previousVisibleAt !== null &&
        frame.previousVisibleAt <= result.phaseEnded && frame.at >= result.phaseStarted);
      const intervals = overlapping.map(frame => {
        assert.ok(Math.abs(frame.at - frame.previousVisibleAt - frame.visibleIntervalMs) < .001);
        assert.ok(Math.abs(frame.rafAt - frame.previousRafAt - frame.intervalMs) < .001);
        return frame.visibleIntervalMs;
      });
      assert.equal(row.metrics.activeFrameMs.n, intervals.length);
      assert.equal(row.metrics.frameBudgetMissRatio,
        intervals.filter(value => value > config.protocol.gate.frameMs).length / intervals.length);
    }
    verifiedActors += committed.size;
    peakReadyCount = Math.max(peakReadyCount, peakCount);
    peakReadyBytes = Math.max(peakReadyBytes, peakBytes);
    heavySteps.push(...result.jobs.filter(job => job.templateKey === 'heavy').map(job => job.spawnCpuMs));
    passed++;
  }
}
console.log(JSON.stringify({ passed, failed, independentProofs: proofs.size,
  verifiedActors, measuredGenerations: [...measuredGenerations], peakReadyCount, peakReadyBytes,
  heavyStepMs: heavySteps.length ? { n: heavySteps.length, minimum: Math.min(...heavySteps), maximum: Math.max(...heavySteps) } : null,
  coverage: Object.fromEntries([...scopes].map(([key, matrix]) => [key, Object.fromEntries(matrix)])) }, null, 2));
