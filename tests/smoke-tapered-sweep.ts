import assert from 'node:assert/strict';
import { estimateSweep, voxelizeSweep, containsSweepPoint } from '../research/e5/tapered-sweep.mjs';
const source = (knots: number[][], budget?: object) => ({ prototypeVersion: 1, kind: 'tapered-sweep', knots, ...(budget ? { budget } : {}) });
const rod = source([[0,0,0,1],[0,4,0,1]]), result = voxelizeSweep(rod); assert.ok(result.ok);
assert.deepEqual(voxelizeSweep(rod), result); assert.ok(result.cells.some((cell: number[]) => cell.join() === '0,-1,0')); assert.ok(result.cells.some((cell: number[]) => cell.join() === '0,5,0'));
assert.ok(!containsSweepPoint([2,2,0], rod.knots));
for (const knots of [
  [[-4,0,0,1.2],[0,0,0,1.2],[0,4,0,.6]],
  [[-5,-5,0,2],[0,0,0,1.5],[-3,4,0,1],[4,6,0,.6]],
  [[-4,-4,0,1],[4,4,0,1],[-4,4,0,1],[4,-4,0,1]],
  [[0,0,0,4],[1,0,0,.5]], // Contained sphere / concave minimum case.
]) {
  const output = voxelizeSweep(source(knots)); assert.ok(output.ok); assert.ok(output.work.distanceTests <= output.work.distanceTestsUpperBound);
  assert.ok(output.cells.every((cell: number[]) => containsSweepPoint(cell, knots)));
}
// Independent dense sphere sampling: agreement away from the analytic boundary.
let seed = 1234; const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 0x100000000);
for (let trial = 0; trial < 400; trial++) {
  const a = [0,0,0,.5 + random()*3], b = [2+random()*5,random()*3,random()*3,.5+random()*3], point = [random()*10-2,random()*7-2,random()*7-2];
  let sampled = Infinity;
  for (let step = 0; step <= 2048; step++) { const t = step/2048, r = a[3]!+(b[3]!-a[3]!)*t; sampled = Math.min(sampled, point.reduce((sum,p,i) => sum+(p-a[i]!-(b[i]!-a[i]!)*t)**2,0)-r*r); }
  if (Math.abs(sampled) > 1e-4) assert.equal(containsSweepPoint(point,[a,b]), sampled <= 0);
}
for (const invalid of [source([[0,0,0,1],[0,0,0,2]]),source([[0,0,0,0],[1,0,0,1]]),source([[NaN,0,0,1],[1,0,0,1]]),source([[0,0,0,33],[1,0,0,1]]),{...rod, execute:'fetch()'},source(rod.knots,{candidateCells:250001})]) assert.equal(voxelizeSweep(invalid).ok,false);
const sparse = estimateSweep(source([[-128,-128,-128,.5],[128,128,128,.5]])); assert.ok(!sparse.ok); assert.equal(sparse.errors[0].code,'CandidateBudget');
const work = estimateSweep(source(Array.from({length:32},(_,i)=>[i%2 ? 20:-20,i,i%3 ? 20:-20,3]))); assert.ok(!work.ok); assert.equal(work.errors[0].code,'DistanceBudget');
const voxels = voxelizeSweep(source(rod.knots,{voxels:1})); assert.ok(!voxels.ok); assert.equal(voxels.errors[0].code,'VoxelBudget'); assert.equal('cells' in voxels,false);
assert.ok(!voxelizeSweep(source([[.35,.35,.35,.01],[.36,.36,.36,.01]])).ok);
console.log('PASS private tapered sweep: caps/taper/elbow/S/crossing/contained balls, 400 oracle comparisons, determinism and pre-allocation budgets');
