// Optional post-run differential checks. Execute only after reviewing the recorded proposals.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve,join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { here, records, target, materialize, hash } from './common.mjs';

const folder = process.argv[2] ? resolve(process.argv[2]) : join(here,'results');
const url = pathToFileURL(resolve(target)).href;
const candidates = new Map();
for (const call of records(join(folder,'calls.ndjson')).filter(c=>c.event==='finished')) {
  const {candidate} = materialize(folder,call);
  candidates.set(url+'?'+call.id,candidate);
}
registerHooks({
  resolve(specifier,context,next) {
    if (context.parentURL?.includes('/voxel-core/src/') && specifier.endsWith('.js'))
      return next(specifier.slice(0,-3)+'.ts',context);
    return next(specifier,context);
  },
  load(name,context,next) {
    if (!candidates.has(name)) return next(name,context);
    return {format:'module-typescript',source:candidates.get(name),shortCircuit:true};
  }
});
const baseline = await import(url);
const voxel = (x,y,z,material=0) => ({x,y,z,sx:1,sy:1,sz:1,material,
  color: material%2 ? [.95,.1,.3] : [.21,.44,.28]});
let seed = 417;
const random = () => (seed = (Math.imul(seed,1664525)+1013904223)>>>0)/2**32;
const inputs = [[],[voxel(0,0,0)],[voxel(-1,0,1),voxel(-.9,0,1,65535)],
  [voxel(-10000,0,0),voxel(0,200,30),voxel(10000,7,9,1)]];
for (let size=1;size<=16;size++) {
  const points = [];
  for (let x=-size;x<size;x++) for (let y=0;y<5;y++) for (let z=0;z<3;z++)
    if (random()>.25) points.push(voxel(x+.1,y,z,Math.floor(random()*4)));
  inputs.push(points);
}
function exercise(module) {
  const prepared = module.createPreparedGreedyMesher();
  return inputs.flatMap(points => [false,true].map(flat => [
    module.meshGreedy(points,flat),prepared(points,flat,()=>{},true)
  ]));
}
const expected = exercise(baseline);
const before = hash(JSON.stringify(inputs));
for (const name of candidates.keys()) {
  assert.deepEqual(exercise(await import(name)),expected,name);
  assert.equal(hash(JSON.stringify(inputs)),before);
}
console.log(candidates.size,'candidates,',inputs.length*4,'geometry comparisons each');
