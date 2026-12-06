import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createDirtyMeshing } from '../../examples/terrain/src/dirty-meshing.ts';
import { meshChunk, prepareChunk } from '../../examples/terrain/src/mesh.ts';
import { makeWorld } from '../../examples/terrain/src/world.ts';
import { compareGeometry } from './voxel-faces.mjs';

export const terrainLifecycleId = 'terrain-versioned-mesh-publication/v1';

export async function terrainLifecycleCase(seed) {
  const world = makeWorld(16, 'empty', seed, 2);
  const changes = [], commits = [], builds = [], frames = [];
  const scheduler = createDirtyMeshing(frame => frames.push(frame), (ids, signal) =>
    new Promise(resolve => builds.push({ jobs: ids.map(id => prepareChunk(world, id)), signal, resolve })),
  world.isCurrent, (results, signal, current) => {
    assert.equal(signal.aborted, false);
    assert.equal(current(), true);
    for (const { trace, geometry } of results) {
      const currentInput = world.prepare(trace.chunk);
      const shape = compareGeometry(currentInput, geometry);
      commits.push({ chunk: trace.chunk, dependencies: trace.dependencies, epoch: world.epoch, ...shape });
    }
    return results;
  });
  const flush = () => {
    assert.equal(frames.length, 1, 'Expected one scheduled flush');
    frames.shift()();
    assert.equal(builds.length, 1, 'Expected one in-flight batch');
    return builds.shift();
  };
  const settle = async ({ resolve, jobs }) => {
    resolve(jobs.map(job => ({ trace: job, geometry: meshChunk(job.input).geometry })));
    await setImmediate();
  };
  try {
    const edits = world.paint([[15, 2, 1]], 1);
    const first = scheduler.enqueue(edits.dirty, true);
    const old = flush();
    // A diagonal halo change is observed through dependency versions, with the
    // old work allowed to finish instead of being cooperatively aborted.
    changes.push(world.paint([[16, 3, 2]], 2));
    assert.ok(old.jobs.some(job => !world.isCurrent(job.chunk, job.dependencies)));
    assert.equal(old.signal.aborted, false);
    await settle(old);
    assert.equal(commits.length, 0);
    const replacement = flush();
    await settle(replacement);
    assert.equal((await first).length, commits.length);
    assert.ok(commits.length > 0);
    const afterStale = commits.length;

    const repaint = world.paint([[15, 2, 1]], 3);
    const waiter = scheduler.enqueue(repaint.dirty, true);
    const superseded = flush();
    const remove = world.paint([[15, 2, 1]], 0);
    const next = scheduler.enqueue(remove.dirty, true);
    assert.ok(superseded.signal.aborted);
    await settle(superseded);
    assert.equal(commits.length, afterStale);
    await settle(flush());
    const [a, b] = await Promise.all([waiter, next]);
    assert.deepEqual(a, b);
    assert.equal(a.length, commits.length - afterStale);
    assert.ok(a.length > 0);
    const beforeClose = commits.length;

    const closing = scheduler.enqueue(edits.dirty, true);
    const closingCheck = assert.rejects(closing, { name: 'AbortError' });
    const detached = flush();
    scheduler.close();
    assert.ok(detached.signal.aborted);
    await closingCheck;
    await settle(detached);
    assert.equal(commits.length, beforeClose);
    const terminal = scheduler.status();
    assert.equal(terminal.pending, 0);
    assert.equal(terminal.running, false);
    assert.ok(terminal.discarded >= 2);
    return { changes: changes.length, commits, terminal, staleUnaborted: true, superseded: true, lateReplyAfterClose: true };
  } finally { scheduler.close(); }
}
