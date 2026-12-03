import assert from 'node:assert/strict';
import { auditSurface } from '../examples/terrain/src/audit.js';
import { createDirtyMeshing } from '../examples/terrain/src/dirty-meshing.js';
import { meshChunk, prepareChunk } from '../examples/terrain/src/mesh.js';
import { packMeshBuffers } from '../examples/terrain/src/mesh-buffers.js';
import { replaceMeshPlanes } from '../examples/terrain/src/mesh-planes.js';
import { makeWorld, type Point } from '../examples/terrain/src/world.js';

const world = makeWorld(16, 'empty', 417);
const stamp = world.meshVersion(0);
assert.deepEqual(stamp.map(([source]) => source), [0, 1, 4, 5], 'corner includes a diagonal source');
assert.deepEqual(world.paint([[20, 8, 20]], 1).dirty, [5]);
assert.ok(world.isCurrent(0, stamp), 'neighbor interior cannot invalidate an unsampled halo');
assert.deepEqual(world.paint([[15, 8, 15]], 1).dirty, [0, 1, 4, 5]);
const before = prepareChunk(world, 0);
const beforeMesh = meshChunk(before.input).geometry;
assert.deepEqual(world.paint([[16, 9, 16]], 1).dirty, [0, 1, 4, 5]);
assert.ok(!world.isCurrent(0, before.dependencies));
assert.deepEqual(meshChunk(before.input).geometry, beforeMesh, 'a captured halo owns an immutable snapshot');
const after = meshChunk(world.prepare(0)).geometry;
assert.deepEqual(after.positions, beforeMesh.positions, 'a diagonal changes AO without changing occupied faces');
assert.notDeepEqual(after.colors, beforeMesh.colors);
auditSurface(world, new Map(world.ids.map(id => [id, meshChunk(world.prepare(id)).geometry])));
assert.deepEqual(world.paint([[16, 8, 9]], 3).dirty, [0, 1], 'face neighbor');
assert.deepEqual(world.paint([[16, 8, 9]], 2).dirty, [0, 1], 'material-only edit');
const epoch = world.epoch;
assert.deepEqual(world.brush([[2, 3, 4], [2, 3, 4]]), { edits: [], dirty: [] });
assert.throws(() => world.paint([[2, 3, 4], [-1, 3, 4]], 3), RangeError);
assert.equal(world.read(2, 3, 4), 0);
assert.equal(world.epoch, epoch);

const ticks: (() => void)[] = [];
type Result = { trace: ReturnType<typeof prepareChunk> };
const builds: { jobs: Result[]; finish: () => void }[] = [];
const commits: number[][] = [];
const queue = createDirtyMeshing(flush => ticks.push(flush), ids => new Promise<Result[]>(resolve => {
  const jobs = ids.map(id => ({ trace: prepareChunk(world, id) }));
  builds.push({ jobs, finish: () => resolve(jobs) });
}), world.isCurrent, results => {
  const ids = results.map(({ trace }) => trace.chunk);
  commits.push(ids);
  return ids;
});

const first = queue.enqueue([0, 1]);
const second = queue.enqueue([0, 4]);
assert.equal(ticks.length, 1);
ticks.shift()!();
assert.deepEqual(builds[0].jobs.map(({ trace }) => trace.chunk), [0, 1, 4]);
const third = queue.enqueue(world.paint([[16, 9, 16]], 0).dirty);
builds[0].finish();
await Promise.resolve();
assert.deepEqual(commits, [], 'no part of a stale seam was published');
assert.equal(queue.status().discarded, 3);
ticks.shift()!();
const fourth = queue.enqueue(world.paint([[53, 8, 8]], 2).dirty);
builds[1].finish();
await Promise.resolve();
assert.deepEqual(commits, [[0, 1, 4, 5]], 'a remote edit does not discard a current seam');
ticks.shift()!();
builds[2].finish();
assert.deepEqual(await Promise.all([first, second, third, fourth]), Array.from({ length: 4 }, () => [0, 1, 4, 5, 3]));
assert.equal(queue.status().coalesced, 1);

const closing = queue.enqueue([0]);
ticks.shift()!();
queue.close();
builds[3].finish();
await assert.rejects(closing, { name: 'AbortError' });
assert.deepEqual(commits, [[0, 1, 4, 5], [3]], 'a closed world cannot publish an in-flight result');
console.log('PASS terrain versions: exact halo invalidation, diagonal AO, atomic edits, per-tick deduplication and stale result rejection');

const bricks = makeWorld(16, 'empty', 417, 1, { regionSide: 8 });
const corner = bricks.paint([[7, 7, 7], [8, 8, 8]], 2);
assert.deepEqual(corner.dirty, bricks.ids, 'the 3D corner touches all eight sampled brick halos');
const brickAudit = auditSurface(bricks, new Map(bricks.ids.map(id => [id, meshChunk(bricks.prepare(id)).geometry])));
assert.equal(brickAudit.unitFaces, 12);
assert.equal(brickAudit.quads, 12);

for (const fixture of ['empty', 'solid', 'mixed'] as const) {
  const masked = makeWorld(16, fixture, 417, 8, { trackPlanes: true });
  const geometries = new Map(masked.ids.map(id => [id, packMeshBuffers(meshChunk(masked.prepare(id)).geometry)]));
  const edits: [Point[], number][] = [
    [[[4, 15, 5]], 0], // split a rectangle beginning outside the patch
    [[[4, 15, 5]], 1], // remerge the rectangle
    [[[4, 15, 5]], 3], // split on material only
    [[[15, 8, 15], [16, 9, 16], [15, 7, 16]], 0],
    [[[15, 8, 15], [16, 9, 16], [15, 7, 16]], 2],
    [[[16, 9, 16], [16, 8, 15]], 3],
  ];
  for (let start = 0; start < edits.length;) {
    const end = start === 3 ? edits.length : start + 1;
    const since = masked.epoch, dirty = new Set<number>();
    for (const [points, material] of edits.slice(start, end)) {
      for (const id of masked.paint(points, material).dirty) dirty.add(id);
    }
    for (const id of dirty) {
      const planes = masked.dirtyPlanes(id, since);
      assert.ok(planes);
      const patch = meshChunk(prepareChunk(masked, id, planes).input).geometry;
      const assembled = replaceMeshPlanes(geometries.get(id)!, patch, masked.origin(id), masked.regionSide, planes);
      const existing = packMeshBuffers(meshChunk(masked.prepare(id)).geometry);
      assert.deepEqual(assembled.buffer, existing.buffer, `${fixture}: masked job on region ${id} must be byte-identical`);
      geometries.set(id, assembled);
    }
    start = end;
  }
  auditSurface(masked, geometries);
}
console.log('PASS terrain regions: 3D brick corners and byte-identical dirty planes after split, remerge, material and seam edits');
