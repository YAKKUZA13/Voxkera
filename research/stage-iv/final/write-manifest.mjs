import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('./', import.meta.url));
const [productionDecisionFile, gameLockPath = resolve(root, '../../../../stage-iv-followup/package-lock.json')] = process.argv.slice(2);
assert.ok(productionDecisionFile, 'Pass the path to the recorded production decision');
const read = async file => JSON.parse(await readFile(file, 'utf8'));
const pairs = await read(resolve(root, 's1-s3.json'));
const metrics = await read(resolve(root, 's3-metrics.json'));
const soak = await read(resolve(root, 'soak.json'));
const input = await read(resolve(root, 'input.json'));
const decisions = await read(resolve(productionDecisionFile));
const manifestFor = (data, id) => data.variants.find(variant => variant.id === id).manifest;
const candidate = manifestFor(pairs, 'candidate');
const control = manifestFor(pairs, 'baseline');
const gameLockBytes = await readFile(gameLockPath);
assert.equal(createHash('sha256').update(gameLockBytes).digest('hex'), candidate.dependencyLock);
const gameLock = JSON.parse(gameLockBytes).packages;
const packageVersions = { PathOfBydlo: gameLock[''].version, Babylon: gameLock['node_modules/@babylonjs/core'].version,
  Playwright: gameLock['node_modules/playwright'].version, Vite: gameLock['node_modules/vite'].version };
const expectedCandidateFlags = {
  bounds: 'affine', snapshotTransport: 'transfer', animationPose: 'borrowed',
  shaderDefines: 'reuse', snapshotDecode: 'share-unchanged', architectureGeometry: 'typed', pavingResidency: 'eager',
};
assert.equal(pairs.results.length, 42);
assert.equal(metrics.results.length, 6);
assert.equal(soak.results.length, 1);
assert.ok(soak.results[0].elapsedMs >= 1_800_000);
for (const data of [pairs, metrics, soak, input]) {
  const built = manifestFor(data, 'candidate');
  assert.equal(built.revision, candidate.revision);
  assert.equal(built.dependencyLock, candidate.dependencyLock);
  assert.deepEqual(built.bundle, candidate.bundle);
  for (const row of data.results.filter(row => row.variant === 'candidate')) {
    for (const [key, value] of Object.entries(expectedCandidateFlags)) assert.equal(row.config[key], value, key);
    assert.equal(row.snapshotTransport.actual, 'transfer');
  }
}
assert.deepEqual(manifestFor(metrics, 'baseline').bundle, control.bundle);
const artifacts = [];
for (const entry of (await readdir(root, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).sort((a, b) => resolve(a.parentPath, a.name).localeCompare(resolve(b.parentPath, b.name)))) {
  const full = resolve(entry.parentPath, entry.name);
  const path = relative(root, full).replaceAll('\\', '/');
  if (path === 'manifest.json') continue;
  const bytes = await readFile(full);
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  const decoded = path.endsWith('.heapprofile.gz') ? gunzipSync(bytes) : null;
  artifacts.push({ path, bytes: bytes.byteLength, sha256: sha256(bytes),
    ...(decoded && { originalBytes: decoded.byteLength, originalSha256: sha256(decoded) }) });
}
const finalSoak = soak.results[0];
const delivery = finalSoak.snapshotTransport?.reliableDelivery;
const zeroCleanup = value => Boolean(value) && ['meshes', 'materials', 'liveInstances'].every(key => value[key] === 0);
const checks = {
  pairedTrials: pairs.results.length,
  pairedFrameSkips: pairs.results.reduce((sum, row) => sum + row.skippedTicks, 0),
  fixedInputExactAcknowledgements: input.results.map(row => ({ case: row.case, variant: row.variant,
    count: row.fixedInput.probes.filter(probe => probe.acknowledged?.tick === probe.targetTick &&
      probe.acknowledged?.appliedTick === probe.targetTick).length })),
  soak: {
    elapsedMs: finalSoak.elapsedMs, simulatedTicks: finalSoak.simulatedTicks,
    skippedTicks: finalSoak.skippedTicks, outcome: finalSoak.outcome, reliableDelivery: delivery,
    reliableDeliveryMatches: Boolean(delivery && delivery.received === delivery.applied),
    zeroSceneAfterUnload: zeroCleanup(finalSoak.cleanup),
    zeroSceneAfterReload: zeroCleanup(finalSoak.reload?.cleanup),
  },
};
const generated = {
  schemaVersion: 1,
  stage: 'IV',
  candidate: { engineRevision: '945e8c91449bb0c77d611bf3e5f4fffbbe3f43bd', game: candidate, activeConfiguration: expectedCandidateFlags },
  control: { game: control, diagnosticsInputBuild: manifestFor(input, 'baseline') },
  environment: { ...pairs.environment, packageVersions },
  diagnosticsEnvironment: { allocations: metrics.environment, input: input.environment, soak: soak.environment },
  scenarios: pairs.results.filter(row => row.block === 0 && row.variant === 'baseline')
    .map(row => ({ case: row.case, seed: row.seed, size: row.size, dungeonHash: row.dungeonHash, config: row.config })),
  units: { timings: 'ms', transportCpuRate: 'ms/s', memory: 'B', allocationRate: 'B/s' },
  checks,
  productionDefaults: decisions,
  reproducibleRuns: ['Pairs', 'Metrics', 'Input', 'Soak'].map(name => `powershell -File research/stage-iv/final/run.ps1 ${name}`),
  correctnessRunners: ['research/stage-iv/run-final-correctness.ps1', 'research/stage-iv/final/probe-memory.mjs'],
  artifacts,
};
await writeFile(resolve(root, 'manifest.json'), JSON.stringify(generated, null, 2) + '\n');
