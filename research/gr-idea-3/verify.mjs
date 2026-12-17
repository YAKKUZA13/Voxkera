import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { judge } from './judge.mjs';

const dir = 'research/gr-idea-3';
const results = process.argv[2] ?? join(dir,'results');
const lines = path => readFileSync(path,'utf8').trim().split('\n').map(JSON.parse);
const oracle = JSON.parse(readFileSync(join(dir,'oracle.json'),'utf8'));
const log = lines(join(results,'attempts.ndjson'));
const tasks = JSON.parse(readFileSync(join(dir,'hypotheses.json'),'utf8'));
assert.equal(log.length, tasks.length*4);
assert.equal(new Set(log.map(r => r.benchmark)).size,1);
assert.equal(new Set(log.map(r => r.revision)).size,1);
execFileSync('git',['diff','--exit-code',log[0].revision,'--','packages/voxel-core/src',
  'scripts/greedy-fixtures.mjs','examples/terrain/src/world.ts',
  ...['bench.mjs','judge.mjs','delegate.mjs','run.mjs','hypotheses.json','oracle.json'].map(f => join(dir,f))]);
const hashes = new Map();
for (const mode of ['runner','replay']) {
  for (const task of tasks) {
    const id = mode+'-'+task.id;
    const attempts = log.filter(r => r.id === id);
    assert.deepEqual(attempts.map(r => r.event),['started','finished']);
    const result = attempts[1];
    assert.deepEqual(result.task,task);
    assert.equal(result.error,undefined);
    assert.equal(result.candidateHash,hashes.get(task.id) ?? result.candidateHash);
    hashes.set(task.id,result.candidateHash);
    const passes = result.passes.map((p,i) => judge(join(results,id+'-'+i+'.ndjson'),oracle));
    assert.deepEqual(passes,result.passes);
    assert.equal(passes.length,mode === 'runner' && passes[0].pass ? 2 : 1);
    assert.equal(result.accepted,passes.every(p => p.pass));
    const patch = join(results,id+'.patch');
    assert.equal(existsSync(patch),mode === 'runner' && result.accepted);
    if (existsSync(patch)) execFileSync('git',['apply','--check',patch]);
  }
}

// Inject faults into a private copy of a measured trial.
const scratch = mkdtempSync(join(tmpdir(),'gr3-'));
const file = join(scratch,'trial.ndjson');
const trial = lines(join(results,log[0].id+'-0.ndjson'));
function inject(change) {
  const copy = structuredClone(trial);
  change(copy);
  writeFileSync(file,copy.map(r => JSON.stringify(r)).join('\n'));
  return judge(file,oracle);
}
try {
  assert.throws(() => inject(r => r[0].inputHash = 'changed'),assert.AssertionError);
  assert.throws(() => inject(r => r[2].hash = 'changed'),assert.AssertionError);
  assert.throws(() => inject(r => r.pop()),assert.AssertionError);
  assert.throws(() => inject(r => r[1].arm = 1),assert.AssertionError);
  assert.ok(inject(r => r[2].rss = 2 ** 40).regressions.includes('rss'));
  assert.ok(inject(r => r[2].allocations = 10000).regressions.includes('typed arrays'));
  assert.ok(inject(r => r.slice(1).forEach(x => x.times.fill(1))).regressions.includes('noise'));
} finally {
  if (existsSync(file)) unlinkSync(file);
  rmdirSync(scratch);
}
console.log('Verified journal, measurements, patches and seven negative controls.');
