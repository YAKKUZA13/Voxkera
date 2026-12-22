import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';
import { here, target, original, protocol, records, hash, read, materialize, evaluate, tasks } from './common.mjs';

// Run only reviewed proposals. Worktrees are for isolation of files, not untrusted code.
const folder = resolve(process.argv[2]);
const src = 'packages/voxel-core/src';
const tsc = resolve(process.env.GR3_TSC ?? 'node_modules/typescript/lib/tsc.js');
assert.ok(existsSync(tsc));
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
const revision = git('.','rev-parse','HEAD');
const benchmark = protocol();
const calls = records(join(folder,'calls.ndjson')).filter(c=>c.event==='finished');
assert.equal(new Set(calls.map(c=>c.id)).size,tasks.length*2);
assert.equal(calls.length,tasks.length*2);
const work = join(folder,'work');
mkdirSync(work,{recursive:true});
const journal = row => appendFileSync(join(folder,'measurements.ndjson'),JSON.stringify(row)+'\n');
const check = () => {
  assert.equal(git('.','rev-parse','HEAD'),revision);
  assert.equal(git('.','status','--porcelain','--',src,'scripts/greedy-fixtures.mjs','examples/terrain/src/world.ts','research/gr-idea-3'),'');
  assert.equal(protocol(),benchmark);
};
check();
for (const call of calls) {
  const {id} = call;
  const {candidate,proposal,mode} = materialize(folder,call);
  const controlled = mode==='runner';
  const tree = join(work,id);
  const file = join(tree,target);
  const meta = {id,revision,benchmark,candidateHash:hash(candidate),node:process.version};
  const started = performance.now();
  journal({...meta,event:'started'});
  const result = {...meta,event:'finished',passes:[],accepted:false};
  let created = false;
  try {
    assert.ok(!existsSync(tree));
    if (controlled) {
      git('.','worktree','add','--quiet','--detach',tree,revision);
      created = true;
    } else {
      cpSync(src,join(tree,src),{recursive:true});
      cpSync('packages/voxel-core/package.json',join(tree,'packages/voxel-core/package.json'));
    }
    assert.equal(read(file),original);
    writeFileSync(file,candidate);
    const verify = () => {
      check();
      assert.equal(read(file),candidate);
      if (controlled) {
        assert.equal(git(tree,'rev-parse','HEAD'),revision);
        assert.equal(git(tree,'status','--porcelain'),'M '+target);
      }
    };
    verify();
    execFileSync(process.execPath,[tsc,'--noEmit','--target','es2022','--module','nodenext','--strict','--skipLibCheck',file],
      {timeout:30000});
    for (let pass=0;pass<2;pass++) {
      const raw = join(folder,id+'-'+pass+'.ndjson');
      assert.ok(!existsSync(raw));
      execFileSync(process.execPath,[join(here,'../bench.mjs'),tree,mode,raw],{timeout:120000});
      verify();
      const decision = evaluate(raw,proposal,mode);
      result.passes.push(decision);
      if (!decision.pass || !decision.selected) break;
    }
    result.accepted = result.passes.length===2 && result.passes.every(p=>p.pass && p.selected);
    if (controlled && result.accepted) writeFileSync(join(folder,id+'.patch'),execFileSync('git',['diff','--',target],{cwd:tree}));
  } catch (error) {
    result.error = String(error.stdout?.length ? error.stdout : error.message).replaceAll(folder,'<run>').slice(0,400);
    result.accepted = false;
    process.exitCode = 1;
  } finally {
    if (created) {
      if (read(file)===candidate) writeFileSync(file,original);
      git('.','worktree','remove',tree);
    }
    result.ms = performance.now()-started;
    journal(result);
    console.log(id,Math.round(result.ms),result.accepted,result.error ?? result.passes.map(p=>p.regressions));
  }
}
