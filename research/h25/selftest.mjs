import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calibrateAuthored, applyFrame, buildWorld } from './fixture.mjs';
import { makeGeometryProvider } from './geometry.mjs';
import { createCpuCull, generationLatch, oracleRows, visibilityProof } from './visibility.mjs';
import { owlSource } from './h29/grouping.mjs';

const config = {
  count: 641, geometryCount: 7, materialCount: 4, seed: 417, width: 640, height: 360,
  layout: 'uniform', visibility: .25, tanY: .58, aspect: 16 / 9, motion: 'fixed', frames: 48,
};
const results = [];
for (const layout of ['uniform', 'clusters', 'corridor', 'dense', 'h29-authored']) {
  for (const motion of ['fixed', 'fly', 'teleport', 'churn']) {
    if (layout === 'h29-authored' && motion === 'churn') continue;
    const workload = { ...config, layout, motion };
    if (layout === 'h29-authored') workload.calibration = calibrateAuthored(workload);
    const world = buildWorld(workload);
    const compact = createCpuCull(world, world.chunks);
    let positives = 0;
    for (let step = 0; step < 14; step++) {
      const camera = applyFrame(world, workload, step);
      const result = visibilityProof(world, compact(camera.planes), oracleRows(world, camera));
      assert.ok(result.passed, JSON.stringify({ layout, motion, step, ...result, ids: undefined }));
      positives += result.extra;
      assert.equal(new Set(result.ids).size, result.ids.length);
    }
    results.push({ layout, motion, positives });
  }
}
const world = buildWorld(config);
const camera = applyFrame(world, config, 0);
const goal = oracleRows(world, camera);
const good = createCpuCull(world, world.chunks)(camera.planes);
assert.equal(goal.length, Math.round(config.count * config.visibility));
const firstGroup = good.counts.findIndex(count => count > 0);
const offset = world.groups[firstGroup].start;
const under = { counts: good.counts.slice(), indices: good.indices.slice() };
under.counts[firstGroup]--;
assert.ok(visibilityProof(world, under, goal).missing > 0);
const wrong = { counts: good.counts.slice(), indices: good.indices.slice() };
wrong.indices[offset] = world.ids.length + 10;
assert.ok(visibilityProof(world, wrong, goal).problems.length > 0);
const large = { ...good, counts: good.counts.slice() };
large.counts[firstGroup] = world.groups[firstGroup].count + 1;
assert.ok(visibilityProof(world, large, goal).problems.some(failure => failure.reason === 'capacity'));
const latch = generationLatch();
const first = latch.next(), second = latch.next();
assert.equal(latch.current(first), false);
assert.equal(latch.current(second), true);
latch.close();
assert.equal(latch.current(second), false);
assert.throws(() => latch.next());

const owl = makeGeometryProvider(readFileSync(new URL('../../' + owlSource.source, import.meta.url), 'utf8'));
const { positions, indices } = owl(0);
assert.ok(positions.length > 100 && indices.every(index => index < positions.length / 3));
console.log(JSON.stringify({ cases: results.length * 14, mutations: 3, generation: true,
  semantic: results, owl: { vertices: positions.length / 3, triangles: indices.length / 3 } }));
