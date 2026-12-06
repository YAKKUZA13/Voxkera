import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { typescriptBackend, wasmBackend } from './backends.mjs';
import { nativeBackend } from './native-backend.mjs';
import { fixedCases, invalidInputs, randomCase } from './fixtures.mjs';
import { compareCase, ContractError } from './comparison.mjs';
import { voxelFaces } from './voxel-faces.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({ options: {
  extended: { type: 'boolean' }, seed: { type: 'string', default: '417' },
  'ts-only': { type: 'boolean' }, wasm: { type: 'string' }, 'wasm-simd': { type: 'string' }, native: { type: 'string' },
  only: { type: 'string' }, fixture: { type: 'string' }, output: { type: 'string' },
} });
const seed = Number(values.seed);
assert.match(values.seed, /^\d+$/, '--seed must be an unsigned 32-bit integer');
assert.ok(seed >= 0 && seed <= 0xffffffff, '--seed must be an unsigned 32-bit integer');
assert.ok(!(values['ts-only'] && (values.wasm || values['wasm-simd'] || values.native)), '--ts-only excludes Rust backends');
assert.ok(!(values.only && values.fixture), '--only and --fixture are mutually exclusive');

const randomCount = values.extended ? 10_000 : 60;
const fixed = fixedCases();
const starts = performance.now();
const sha = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

function* cases() {
  if (values.fixture) {
    const { name, input, generation } = JSON.parse(readFileSync(values.fixture, 'utf8'));
    yield { name, input: { ...input, halo: Uint8Array.from(input.halo) }, generation };
  } else if (values.only) {
    const selected = fixed.find(fixture => fixture.name === values.only);
    if (selected) yield selected;
    else {
      const match = /^random-(\d+)$/.exec(values.only);
      assert.ok(match && Number(match[1]) < 10_000, 'Unknown fixture');
      yield randomCase(seed, Number(match[1]));
    }
  } else {
    yield* fixed;
    for (let index = 0; index < randomCount; index++) yield randomCase(seed, index);
  }
}

function serialize(fixture) {
  return { ...fixture, input: { ...fixture.input, halo: Array.from(fixture.input.halo) } };
}

const check = (backend, fixture, expected) => compareCase(backend, voxelFaces, fixture, expected);

function minimize(backend, fixture, failure) {
  let reduced = fixture;
  let attempts = 0;
  let occupied = Array.from(fixture.input.halo.keys()).filter(index => fixture.input.halo[index] !== 0);
  let group = Math.ceil(occupied.length / 2);
  while (group >= 1 && occupied.length > 0 && attempts < 96) {
    let accepted = false;
    for (let offset = 0; offset < occupied.length && attempts < 96; offset += group) {
      const removed = occupied.slice(offset, offset + group);
      const halo = reduced.input.halo.slice();
      for (const index of removed) halo[index] = 0;
      const candidate = { ...reduced, input: { ...reduced.input, halo } };
      attempts++;
      try {
        check(backend, candidate);
      } catch (error) {
        if (error.kind !== failure.kind || error.executionPath !== failure.executionPath) continue;
        reduced = candidate;
        occupied = occupied.filter(index => !removed.includes(index));
        accepted = true;
        break;
      }
    }
    if (!accepted) group = Math.floor(group / 2);
  }
  return { reduced, attempts, occupied: occupied.length };
}

const sensitivity = () => {
  const fixture = fixed.find(candidate => candidate.name === 'halo-ao');
  const { input, generation } = fixture;
  const original = typescriptBackend.mesh(input).geometry;
  const mutations = {
    'lost-face': { kind: 'coverage', damage(geometry) {
      geometry.positions.splice(-12); geometry.normals.splice(-12); geometry.colors.splice(-16);
      geometry.indices.splice(-6); geometry.materialIds.pop();
    } },
    'wrong-material': { kind: 'material', damage(geometry) { geometry.materialIds[0] = 1; } },
    'bad-ao': { kind: 'ao', damage(geometry) { geometry.colors[0] += 0.1; } },
    'out-of-bounds': { kind: 'bounds', damage(geometry) { geometry.positions[0] += 100; } },
    'wrong-winding': { kind: 'orientation', damage(geometry) {
      [geometry.indices[1], geometry.indices[2]] = [geometry.indices[2], geometry.indices[1]];
    } },
  };
  const expected = voxelFaces.reference(input);
  const results = [];
  for (const [label, { kind, damage }] of Object.entries(mutations)) {
    const candidate = structuredClone(original);
    damage(candidate);
    assert.throws(() => check({ mesh: () => ({ geometry: candidate, generation }) }, fixture, expected), { kind });
    results.push({ label, detected: kind });
  }
  assert.throws(() => check({ mesh: () => ({ generation: generation - 1, geometry: original }) }, fixture),
    { kind: 'stale' });
  return [...results, { label: 'stale-publication', detected: 'stale' }];
};

const resultsDir = path.resolve(root, values.output ?? 'artifacts/h23/runs');
mkdirSync(resultsDir, { recursive: true });
const out = mkdtempSync(path.join(resultsDir, values.extended ? 'extended-' : 'smoke-'));
const fixtures = [...cases()];
const baselines = [typescriptBackend];
if (!values['ts-only']) {
  baselines.push(await wasmBackend(path.resolve(root, values.wasm ?? 'artifacts/h23/scalar')));
  if (values['wasm-simd']) baselines.push(await wasmBackend(path.resolve(root, values['wasm-simd']), 'simd'));
}
if (values.native) baselines.push(nativeBackend(path.resolve(root, values.native), fixtures.map(fixture => fixture.input)));
const metrics = Object.fromEntries(baselines.map(({ id, sha256, build, nativeSha256 }) => [id, {
  passed: 0, failures: 0, paths: {}, byKind: {}, ...(sha256 && { wasmSha256: sha256, build }),
  ...(nativeSha256 && { nativeSha256, build }),
}]));
const raw = openSync(path.join(out, 'cases.ndjson'), 'w');
const artifacts = new Set();
const invalid = [];
let mutations;
try {
  mutations = sensitivity();
  for (const fixture of invalidInputs()) {
    assert.throws(() => voxelFaces.reference(fixture.input), { kind: 'input' });
    invalid.push(fixture.name);
  }
  for (const fixture of fixtures) {
    const expected = voxelFaces.reference(fixture.input);
    const inputSha256 = sha(JSON.stringify(serialize(fixture)));
    for (const backend of baselines) {
      const result = metrics[backend.id];
      const row = { fixture: fixture.name, inputSha256, seed, backend: backend.id, generation: fixture.generation };
      try {
        Object.assign(row, check(backend, fixture, expected), { passed: true });
        result.passed++;
      } catch (error) {
        const kind = error instanceof ContractError ? error.kind : 'backend-error';
        const detail = error instanceof ContractError ? error.detail : { error: String(error) };
        Object.assign(row, { passed: false, executionPath: error.executionPath, kind, detail });
        result.failures++;
        result.byKind[kind] = (result.byKind[kind] ?? 0) + 1;
        const id = `${backend.id}-${kind}`;
        if (!artifacts.has(id)) {
          artifacts.add(id);
          const { reduced, attempts, occupied } = minimize(backend, fixture, { kind: error.kind,
            executionPath: error.executionPath });
          writeFileSync(path.join(out, `${id}.json`), JSON.stringify({
            ...serialize(reduced), seed, backend: backend.id, kind, source: serialize(fixture), attempts, occupied,
          }, null, 2));
        }
      }
      const executionPath = row.executionPath ?? 'failed-before-mesh';
      result.paths[executionPath] = (result.paths[executionPath] ?? 0) + 1;
      writeSync(raw, JSON.stringify(row) + '\n');
    }
  }
} finally {
  closeSync(raw);
  for (const backend of baselines) backend.close();
}

const verdict = Object.values(metrics).some(result => result.failures > 0) ? 'contract-mismatch' : 'pass';
const summary = {
  study: 'H23', contract: voxelFaces.id, verdict, seed, scope: values.only ?? values.fixture ?? (values.extended ? 'extended' : 'smoke'),
  revision: git('rev-parse', 'HEAD'), gitStatus: git('status', '--short').split(/\r?\n/).filter(Boolean),
  environment: { node: process.version, os: os.version(), cpu: os.cpus()[0].model, logicalCpus: os.availableParallelism() },
  elapsedMs: Math.round(performance.now() - starts), metrics, invalidInputs: invalid, sensitivity: mutations,
  skippedBackends: {
    ...(!values['wasm-simd'] && { 'v05-wasm-simd': 'Pass --wasm-simd after building the SIMD artifact' }),
    ...(values['ts-only'] && { 'v05-wasm-scalar': 'Explicitly skipped via --ts-only' }),
    'v05-wasm-rayon': 'Requires threaded build, pinned nightly and a cross-origin isolated browser',
    ...(!values.native && { 'native-rust': 'Pass --native after building the optional H23 V05 native batch adapter' }),
    'wgsl-greedy-mesher': 'V14 WGSL covers a heightfield top surface, with no greedy mesher adapter',
  },
};
writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ output: out, ...summary }, null, 2));
if (verdict !== 'pass') process.exitCode = 1;
