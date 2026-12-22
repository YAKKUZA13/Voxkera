import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { judge } from './judge.mjs';

const dir = 'research/gr-idea-3';
const src = 'packages/voxel-core/src';
const target = src + '/voxel-greedy.ts';
const read = path => readFileSync(path,'utf8');
const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
const revision = git('.', 'rev-parse', 'HEAD');
const files = [src, 'scripts/greedy-fixtures.mjs','examples/terrain/src/world.ts',dir];
function check() {
  assert.equal(git('.', 'rev-parse', 'HEAD'), revision);
  assert.equal(git('.', 'status','--porcelain','--',...files),'', 'Commit benchmark and source changes first');
}
check();
const tasks = JSON.parse(read(dir+'/hypotheses.json'));
const reference = JSON.parse(read(dir+'/oracle.json'));
const base = resolve('artifacts/gr-idea-3');
mkdirSync(base,{recursive:true});
const run = mkdtempSync(join(base,'run-'));
console.log(run);
const journal = row => appendFileSync(join(run,'attempts.ndjson'),JSON.stringify(row)+'\n');
const digest = text => createHash('sha256').update(text).digest('hex');
const fingerprint = () => digest(JSON.stringify(files.map(file => git('.', 'rev-parse',revision+':'+file))));
const benchmark = fingerprint();
const original = read(target);
const invoke = (file,args,cwd) => execFileSync(process.execPath,[resolve(dir,file),...args],
  {cwd,timeout:120000,stdio:['ignore','inherit','pipe']});
const results = [];
for (const [index,task] of tasks.entries()) {
  assert.ok(/^[a-z0-9-]+$/.test(task.id));
  const modes = ['replay','runner'];
  if (index % 2) modes.reverse();
  for (const mode of modes) {
    const start = performance.now();
    const id = mode+'-'+task.id;
    const tree = join(run,id);
    const controlled = mode === 'runner';
    const meta = {id,mode,revision,benchmark,task,inputHash:reference.inputHash,node:process.version};
    journal({...meta,event:'started',at:new Date().toISOString()});
    const result = { ...meta, passes:[], accepted:false, authorTokens:null };
    let created = false;
    try {
      check();
      if (controlled) {
        git('.','worktree','add','--quiet','--detach',tree,revision);
        created = true;
        assert.equal(git(tree,'rev-parse','HEAD'),revision);
      } else {
        cpSync(src,join(tree,src),{recursive:true});
      }
      const file = join(tree,target);
      assert.equal(read(file),original);
      invoke('delegate.mjs',[JSON.stringify(task)],tree);
      const candidate = original.replace(task.before, () => task.after);
      assert.equal(read(file),candidate);
      result.candidateHash = digest(candidate);
      const verify = () => {
        check();
        assert.equal(read(file),candidate);
        if (controlled) {
          assert.equal(git(tree,'rev-parse','HEAD'),revision);
          assert.equal(git(tree,'status','--porcelain'), 'M '+target);
        }
      };
      for (let pass = 0; pass < (controlled ? 2 : 1); pass++) {
        verify();
        const raw = join(run,id+'-'+pass+'.ndjson');
        assert.ok(!existsSync(raw));
        invoke('bench.mjs',[tree,mode,raw],'.');
        verify();
        const decision = judge(raw,reference);
        result.passes.push(decision);
        if (!decision.pass) break;
      }
      result.accepted = result.passes.every(p => p.pass);
      if (controlled && result.accepted) {
        const patch = execFileSync('git',['diff','--',target],{cwd:tree});
        assert.ok(patch.length);
        writeFileSync(join(run,id+'.patch'),patch);
      }
    } catch (error) {
      result.accepted = false;
      result.error = error.message.slice(0,2000);
      process.exitCode = 1;
    } finally {
      try {
        if (created) {
          const file = join(tree,target);
          if (read(file) === original.replace(task.before, () => task.after)) writeFileSync(file,original);
          git('.','worktree','remove',tree);
        }
      } catch (error) {
        result.error = 'Inspect worktree: '+error.message;
        result.accepted = false;
        process.exitCode = 1;
      }
      result.elapsedMs = performance.now()-start;
      journal({...result,event:'finished'});
      console.log(id,result.accepted,result.error ?? result.passes.map(p => p.regressions));
      results.push(result);
    }
  }
}
for (const mode of ['replay','runner']) {
  const group = results.filter(r => r.mode === mode);
  const accepted = group.filter(r => r.accepted).length;
  const times = group.map(r => r.elapsedMs).sort((a,b) => a-b);
  console.log({mode,accepted,p95Ms:times[Math.ceil(.95*times.length)-1],
    msPerAccepted:accepted ? times.reduce((a,b)=>a+b)/accepted : null});
}
