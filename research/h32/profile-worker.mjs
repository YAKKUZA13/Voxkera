import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import path from 'node:path';
import { promisify } from 'node:util';
import { clipChunk, greedyChunk } from '../../examples/terrain/src/mesh.ts';
import { createMeshWriters } from '../../examples/terrain/src/mesh-writers.ts';
import { maxQuads } from '../../examples/terrain/src/meshing-protocol.ts';
import { hybridField } from '../../packages/voxel-core/src/greedy-palette.ts';
import { meshGreedy } from '../../packages/voxel-core/src/voxel-greedy.ts';
import { compareGeometry } from '../h23/voxel-faces.mjs';
import { createFixture, seed, snapshot } from './fixtures.mjs';
import { fixtureId, profileCases } from './profile-config.mjs';

const [id, output, mode] = process.argv.slice(2);
const config = profileCases.find(entry => fixtureId(entry) === id);
assert(config && output && (mode === 'phases' || mode === 'sampling'), 'Invalid profile worker arguments');
const world = createFixture(config);
const packets = snapshot(world);
const writer = createMeshWriters();

function digest(type, values) {
  const hash = createHash('sha256');
  hash.update(type);
  for (const value of values) hash.update(value);
  return hash.digest('hex');
}

function build(input, instrumented) {
  const start = performance.now();
  const profile = instrumented ? {
    now: () => performance.now(), lookupMs: 0, maskMs: 0, mergeMs: 0, emissionMs: 0,
    scratchAllocations: 0, scratchBytes: 0, sweep: null,
  } : null;
  const compute = profile ? (voxels, flat) => meshGreedy(voxels, flat, { field: hybridField, profile }) : undefined;
  const { raw, ...work } = greedyChunk(input, undefined, compute);
  const { buffer, clipMs, packMs, accounting } = writer(raw, input, 'exact', maxQuads(input.side, 'exact'));
  const elapsedMs = performance.now() - start;
  const metrics = { elapsedMs, ...work, clipAndPackMs: clipMs + packMs, ...accounting, rawQuads: raw.positions.length / 12 };
  if (profile) {
    const { now, ...phases } = profile;
    Object.assign(metrics, phases);
  }
  return { buffer, raw, metrics };
}

function replay(instrumented) {
  return packets.map(({ id: chunk, input }) => ({ chunk, ...build(input, instrumented) }));
}

if (mode === 'phases') {
  for (let warm = 0; warm < 2; warm++) {
    replay(false);
    replay(true);
  }
  const rows = [];
  for (let repeat = 0; repeat < 3; repeat++) {
    for (const instrumented of [Boolean(repeat % 2), !Boolean(repeat % 2)]) {
      const start = performance.now();
      const results = replay(instrumented);
      const elapsedMs = performance.now() - start;
      rows.push({ repeat, instrumented, elapsedMs, chunks: results.map(({ chunk, metrics }) => ({ chunk, ...metrics })) });
    }
  }
  const semantic = packets.map(({ id: chunk, input, occupancy }) => {
    const baseline = build(input, false);
    const instrumented = build(input, true);
    const baselineHash = digest('typed-mesh', [new Uint8Array(baseline.buffer)]);
    const withProfileHash = digest('typed-mesh', [new Uint8Array(instrumented.buffer)]);
    assert.equal(withProfileHash, baselineHash, `Profile changes typed output on chunk ${chunk}`);
    const proof = compareGeometry(input, clipChunk(baseline.raw, input.origin, input.side));
    return { chunk, origin: input.origin, occupancy, baselineHash, withProfileHash, ...proof };
  });
  const inputParts = packets.flatMap(({ id: chunk, input }) => [JSON.stringify([chunk, input.origin, input.side]), input.halo]);
  writeFileSync(path.join(output, `${id}.json`), JSON.stringify({
    config, seed, inputSha256: digest('halo-v1', inputParts), rows, semantic,
  }, null, 2) + '\n');
} else {
  replay(false);
  replay(false);
  const session = new Session();
  session.connect();
  const post = promisify(session.post).bind(session);
  try {
    await post('Profiler.enable');
    await post('Profiler.setSamplingInterval', { interval: 1000 });
    await post('Profiler.start');
    const start = performance.now();
    let runs = 0;
    do {
      replay(false);
      runs++;
    } while (runs < 30 && performance.now() - start < 180);
    const { profile } = await post('Profiler.stop');
    writeFileSync(path.join(output, `${id}.cpuprofile`), JSON.stringify(profile) + '\n');
    writeFileSync(path.join(output, `${id}.sampling.json`), JSON.stringify({
      warmBatches: 2, sampledBatches: runs, samplingIntervalMicros: 1000, samples: profile.samples.length,
    }) + '\n');
  } finally {
    session.disconnect();
  }
}
