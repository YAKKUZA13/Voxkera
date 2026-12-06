import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';

const [auditPath, ...directories] = process.argv.slice(2);
assert.ok(auditPath && directories.length, 'Pass correctness.json and at least one main result directory');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const sha = value => createHash('sha256').update(value).digest('hex');
const audit = read(auditPath);
assert.equal(audit.status, true);
assert.equal(audit.lifecycle.outcome, 'completed');
let rasterProofs = 0, stockProofs = 0, falsePositives = 0;
for (const scenario of audit.cases) {
  const cases = new Map();
  for (const candidate of scenario.controls) {
    assert.equal(candidate.outcome, 'completed');
    for (const sample of candidate.samples) {
      assert.equal(sample.passed, true);
      if (candidate.variant === 'babylon') {
        assert.deepEqual(sample.missing, []);
        assert.equal(sample.actual, sample.unique);
        stockProofs++;
      } else {
        assert.equal(sample.missing, 0);
        assert.equal(sample.overflow, 0);
        if (!cases.has(sample.tick)) cases.set(sample.tick, { ids: sample.ids, raster: sample.raster });
        else assert.deepEqual({ ids: sample.ids, raster: sample.raster }, cases.get(sample.tick));
        if (candidate.variant === 'resident') {
          assert.equal(sample.indirectCommands, sample.issuedCommands);
          assert.ok(sample.issuedCommands >= sample.nonzeroArgs);
          falsePositives += sample.extra;
        }
        rasterProofs++;
      }
    }
  }
}

const cases = new Map(), keys = new Set(), adapters = new Set();
let completed = 0, failed = 0, frames = 0, residentFrames = 0, residentReadback = 0, residentCommands = 0;
for (const directory of directories) {
  const config = read(path.join(directory, 'config.json'));
  const environment = read(path.join(directory, 'environment.json'));
  assert.equal(config.campaign, 'main');
  assert.deepEqual(environment.buildSourceHashes, audit.buildSourceHashes);
  const filename = path.join(directory, 'trials.ndjson');
  const raw = existsSync(filename + '.gz') ? createReadStream(filename + '.gz').pipe(createGunzip()) : createReadStream(filename);
  for await (const line of createInterface({ input: raw, crlfDelay: Infinity })) {
    const row = JSON.parse(line);
    const key = [row.scenario, row.variant, row.block].join('/');
    assert.ok(!keys.has(key), key + ' repeated');
    keys.add(key);
    const model = config.scenarios.find(scenario => scenario.id === row.scenario);
    const proof = audit.cases.find(scenario => scenario.id === row.scenario);
    assert.ok(model && proof && config.variants.includes(row.variant) && row.block <= config.blocks);
    assert.equal(proof.layoutSha256, sha(JSON.stringify(model)));
    assert.equal(row.environmentId, environment.environmentId);
    if (!cases.has(row.scenario)) cases.set(row.scenario, new Map());
    const matrix = cases.get(row.scenario);
    matrix.set(row.variant, (matrix.get(row.variant) ?? 0) + 1);
    if (row.outcome !== 'completed') {
      assert.ok(row.reason || row.failures?.length);
      failed++;
      continue;
    }
    assert.equal(row.correctness.passed, true);
    assert.equal(row.result.samples.length, model.frames);
    assert.equal(row.result.world.count, model.count);
    assert.equal(row.result.world.groups, model.geometryCount * model.materialCount);
    assert.equal(row.result.samples[0].submitIntervalMs, null);
    assert.equal(row.result.samples[0].rafIntervalMs, null);
    let previous;
    for (const [step, frame] of row.result.samples.entries()) {
      assert.equal(frame.step, step);
      if (previous) {
        assert.equal(frame.previousSubmit, previous.submitAt);
        assert.ok(Math.abs(frame.submitAt - previous.submitAt - frame.submitIntervalMs) < .001);
      }
      previous = frame;
      if (row.variant === 'resident') {
        assert.equal(frame.readbackBytes, 0);
        assert.equal(frame.dispatches, 2);
        assert.equal(frame.indirectDrawCalls, row.result.world.groups);
        assert.equal(frame.visibleCount, null);
        assert.equal(frame.submissions, 1);
        residentFrames++;
        residentReadback += frame.readbackBytes;
        residentCommands += frame.indirectDrawCalls;
      }
      if (row.variant === 'readback') {
        assert.equal(frame.readbackBytes, model.count * 4 + row.result.world.groups * 20 + 4);
        assert.equal(frame.dispatches, 2);
        assert.equal(frame.indirectDrawCalls, 0);
        assert.equal(frame.submissions, 2);
        assert.ok(frame.mapWaitMs >= 0 && frame.readbackHostMs >= 0);
        assert.ok(Math.abs(frame.stageReadMs - frame.mapWaitMs - frame.readbackHostMs) < .001);
        assert.ok(Math.abs(frame.wallToSubmitMs - frame.mapWaitMs - frame.cpuWorkMs) < .001);
      }
      if (row.variant === 'cpu') {
        assert.equal(frame.readbackBytes, 0);
        assert.equal(frame.dispatches, 0);
        assert.equal(frame.indirectDrawCalls, 0);
        assert.equal(frame.submissions, 1);
      }
    }
    if (row.variant !== 'babylon') {
      const adapter = row.result.renderer.identity;
      assert.equal(adapter.isFallbackAdapter, false);
      adapters.add(adapter.vendor + '/' + adapter.architecture);
    }
    const inputFrames = row.result.inputs.filter(event => event.frameAt !== null);
    assert.equal(new Set(inputFrames.map(event => event.frameAt)).size, inputFrames.length);
    assert.equal(row.metrics.inputCoverage.offered, row.offered.length);
    frames += row.result.samples.length;
    completed++;
  }
}
console.log(JSON.stringify({ completed, failed, frames, rasterProofs, stockProofs, falsePositives,
  residentFrames, residentReadback, residentCommands, adapters: [...adapters],
  coverage: Object.fromEntries([...cases].map(([key, modes]) => [key, Object.fromEntries(modes)])),
}, null, 2));
