import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createMeshingPolicy } from '../examples/terrain/src/meshing-policy.js';
import { runMeshingWindow, type MeshPriority } from '../examples/terrain/src/meshing-window.js';
import { makeWorld } from '../examples/terrain/src/world.js';

const plan = (id: string, priority: MeshPriority, inputBytes = 1, outputBytes = 1) =>
  ({ id, priority: () => priority, inputBytes, outputBytes });
const budgets = { jobs: 2, inputBytes: 4, outputBytes: 6 };
const stats = { peakJobs: 0, peakInputBytes: 0, peakReservedOutputBytes: 0 };
const running = new Map<string, () => void>();
const dispatched: string[] = [];
let time = 0;
const build = runMeshingWindow([
  plan('background', 'background', 3, 5),
  plan('prefetch', 'prefetch'),
  plan('visible', 'visible', 2, 4),
  plan('edit', 'visible-edit', 2, 2),
], budgets, job => new Promise(resolve => {
  dispatched.push(job.id);
  running.set(job.id, () => { running.delete(job.id); resolve(job.id); });
}), stats, undefined, () => time);
await setImmediate();
assert.deepEqual(dispatched, ['edit', 'visible'], 'visible work is dispatched first and fills both budgets');
running.get('visible')!();
await setImmediate();
assert.deepEqual(dispatched, ['edit', 'visible', 'prefetch'], 'free worker refills before another worker finishes');
time = 151;
running.get('prefetch')!();
await setImmediate();
assert.equal(dispatched.length, 3, 'aged work waits for its reservation');
running.get('edit')!();
await setImmediate();
assert.equal(dispatched.at(-1), 'background');
running.get('background')!();
assert.deepEqual(await build, ['background', 'prefetch', 'visible', 'edit'], 'result order follows the original plan');
assert.deepEqual(stats, { peakJobs: 2, peakInputBytes: 4, peakReservedOutputBytes: 6 });
await assert.rejects(runMeshingWindow([plan('too large', 'visible', 4, 7)], budgets, async () => assert.fail(), stats), RangeError);

let clock = 0;
const order: string[] = [];
const releases: (() => void)[] = [];
const aging = runMeshingWindow([
  plan('old', 'background'), plan('visible-1', 'visible-edit'), plan('visible-2', 'visible-edit'),
], { jobs: 1, inputBytes: 1, outputBytes: 1 }, job => new Promise(resolve => {
  order.push(job.id);
  releases.push(() => resolve(job.id));
}), stats, undefined, () => clock);
await setImmediate();
clock = 150;
releases.shift()!();
await setImmediate();
assert.deepEqual(order, ['visible-1', 'old']);
releases.shift()!();
await setImmediate();
releases.shift()!();
await aging;

const policy = createMeshingPolicy(16);
const small = { side: 16, density: .5, fixture: 'mixed' as const, masked: false };
const mixed = { ...small, side: 32 };
const select = (p: typeof small, batch: number, warm: boolean) => {
  const { ms, bytes } = policy.estimate(p);
  return policy.transfer(p, ms, bytes, batch, warm, 0, 'visible-edit');
};
assert.equal(select(small, .75, false), false);
assert.equal(select(mixed, 6, true), true);
policy.observe(mixed, .3, 1000);
assert.equal(select(mixed, .3, true), false, 'observed cost changes the route');
const world = makeWorld(16, 'empty', 417, 1);
world.paint([[3, 3, 3]], 1);
assert.equal(world.occupancy(0), 1 / 4096);
world.paint([[3, 3, 3]], 2);
assert.equal(world.occupancy(0), 1 / 4096);
world.paint([[3, 3, 3]], 0);
assert.equal(world.occupancy(0), 0);
console.log('PASS terrain admission: visible order, aging, separate byte caps, immediate refill and measured routing');
