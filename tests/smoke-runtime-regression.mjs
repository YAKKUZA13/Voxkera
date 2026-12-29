import assert from 'node:assert/strict';
import {
  metrics,
  compareFrames,
  checkInputs,
  checkTrace,
  checkWorkload,
  proofIssues,
} from '../scripts/runtime-compiler/regression-check.mjs';

const trial = {
  hardware: { renderer: 'SwiftShader' },
  config: { enemies: 100 },
  size: [1280, 720],
  seed: 1348,
  models: [{ id: 'witch', meshes: 12 }],
  cleanup: { meshes: 0, materials: 0, glBytes: 0 },
  snapshotTransport: { actual: 'transfer', reliableDelivery: { received: 8, applied: 8 } },
};
checkInputs(trial, structuredClone(trial));
for (const change of [
  { hardware: { renderer: 'unrelated' } },
  { seed: 42 },
  { config: { enemies: 300 } },
  { models: [] },
  { cleanup: { meshes: 0, materials: 0, glBytes: 16 } },
  { snapshotTransport: { actual: 'transfer', reliableDelivery: { received: 8, applied: 7 } } },
])
  assert.throws(() => checkInputs(trial, { ...trial, ...change }));
const props = {
  ...trial,
  config: { props: 1000 },
  remainingPropBytes: 64000,
  cleanup: { ...trial.cleanup, glBytes: 64000 },
};
checkInputs(props, structuredClone(props));
for (const remainingPropBytes of [0, 63999, 64001]) {
  const bad = { ...props, remainingPropBytes };
  assert.throws(() => checkInputs(bad, bad));
}
const leaked = { ...props, cleanup: { ...props.cleanup, glBytes: 64001 } };
assert.throws(() => checkInputs(leaked, leaked));
const replay = {
  ...trial,
  config: {
    enemies: 100,
    props: 1000,
    resolution: 720,
    animation: 'full',
    visible: 100,
    terrain: 'static',
    seconds: 10,
    rigs: 'packed',
    clock: 'coupled',
  },
  dungeonHash: 'fixture',
  samples: [
    { stats: { packedRigs: 100 }, packed: [{ renderedActors: 50 }, { renderedActors: 50 }] },
  ],
};
checkWorkload('S1', replay, true);
assert.throws(() => checkWorkload('S2', replay, true));
assert.throws(() => checkWorkload('S1', replay, false));
assert.throws(() =>
  checkWorkload('S1', { ...replay, samples: [{ stats: { packedRigs: 100 }, packed: [] }] }, true),
);
const shot = { name: 'sample', draws: [4, 2], triangles: [100, 100], changed: 0 };
assert.deepEqual(proofIssues([shot]), []);
for (const change of [
  { draws: [4, 4] },
  { draws: [4, 5] },
  { changed: 1 },
  { triangles: [100, 98] },
])
  assert(proofIssues([{ ...shot, ...change }]).length);
const trace = [
  [0, 'a', 'b'],
  [1, 'c', 'd'],
];
checkTrace(trace, trace, 2);
assert.throws(() => checkTrace(trace, [trace[0]], 2));
assert.throws(() => checkTrace(trace, [trace[0], [1, 'c', 'e']], 2));
assert.throws(() => checkTrace([trace[1]], [trace[1]], 1));
const a = { width: 2, height: 1, channels: 3, pixels: [0, 0, 0, 50, 60, 70] };
const b = { ...a, channels: 4, pixels: [0, 0, 0, 255, 50, 60, 70, 255] };
assert.equal(compareFrames(a, b).changed, 0);
b.pixels[4]++;
assert.deepEqual(compareFrames(a, b), { changed: 1, maxDelta: 1, foreground: 1 });
assert.throws(() => compareFrames({ ...a, pixels: Array(6).fill(0) }, b));
assert.deepEqual(metrics([null]), { samples: 0, p50: null, p95: null, p99: null });
assert.deepEqual(metrics(Array.from({ length: 100 }, (_, i) => 100 - i)), {
  samples: 100,
  p50: 50,
  p95: 95,
  p99: 99,
});
assert.throws(() => metrics([NaN]));
console.log(
  'PASS regression checks for mixed devices, inputs, cleanup, trace, event delivery, RGB and percentile ranks',
);
