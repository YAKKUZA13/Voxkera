import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { judge } from '../judge.mjs';

export const here = import.meta.dirname;
export const read = path => readFileSync(path,'utf8').replaceAll('\r\n','\n');
export const json = path => JSON.parse(read(path));
export const records = path => read(path).trim().split('\n').map(JSON.parse);
export const hash = data => createHash('sha256').update(data).digest('hex');
export const tasks = json(join(here,'tasks.json'));
export const target = 'packages/voxel-core/src/voxel-greedy.ts';
export const original = read(target);
export const oracle = json(join(here,'../oracle.json'));
export const protocol = () => hash(JSON.stringify([
  '../bench.mjs','../judge.mjs','../oracle.json','../../../scripts/greedy-fixtures.mjs',
  '../../../examples/terrain/src/world.ts','tasks.json','author.mjs','common.mjs','measure.mjs'
].map(name => read(join(here,name)))));

export function materialize(folder, call) {
  const {id,proposalHash,sourceHash} = call;
  const [mode,name] = id.split('-');
  const [,lo,hi] = tasks.find(t => t[0]===name);
  assert.ok(['ordinary','runner'].includes(mode) && id===mode+'-'+name);
  const proposal = json(join(folder,id+'.json'));
  assert.equal(hash(JSON.stringify(proposal)),proposalHash);
  assert.equal(hash(original),sourceHash);
  const lines = original.split('\n');
  let limit = hi+1;
  for (const {first,last,code} of proposal.edits.toSorted((a,b)=>b.first-a.first)) {
    assert.ok(Number.isInteger(first) && Number.isInteger(last) && lo<=first && first<=last && last<limit);
    assert.equal(typeof code,'string');
    lines.splice(first-1,last-first+1,code);
    limit = first;
  }
  const candidate = lines.join('\n');
  assert.notEqual(candidate,original);
  return {candidate,proposal,mode};
}

export function evaluate(path,proposal,mode) {
  const decision = judge(path,oracle);
  if (mode==='runner') return {...decision, selected:decision.pass};
  const data = records(path).slice(1);
  const values = [0,1].map(arm => {
    const times = data.filter(r=>r.arm===arm).flatMap(r=>r.times).sort((a,b)=>a-b);
    return times[Math.ceil(times.length*(proposal.metric==='median'?.5:.95))-1];
  });
  const improvement = 100*(1-values[1]/values[0]);
  return {...decision,improvement,selected:improvement>proposal.minimumPercent};
}
