const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process'),assert=require('node:assert/strict');
const runs=process.argv.slice(2);
const results=[];
for(const [i,file] of runs.entries()){
 const id='ab'[i];
 const a=id==='a';
 const raw=fs.readFileSync(file,'utf8').trim();
 const orig=a?raw.split(/\r?\n/).map(x=>JSON.parse(x)):JSON.parse(raw);
 const folder=path.resolve(__dirname,'../gr-idea-8-'+id);
 const tmp=fs.mkdtempSync(path.join(require('os').tmpdir(),'negative-'));
 const sample=path.join(tmp,'test.json');
 if(!a){
  const script=fs.readFileSync(path.join(__dirname,'../gr-idea-8-b/evidence/verifier.mjs'),'utf8');
  assert.ok(script.includes("'/tmp/b.json'"));
  fs.writeFileSync(path.join(tmp,'verify.mjs'),script.replace("'/tmp/b.json'",'process.argv[2]'));
 }
 for(const test of ['original','wrongInput','duplicatePair','zeroGeometry','reportedFault']){
  const data=structuredClone(orig);
  const rows=a?data.filter(r=>r.block>=0):data.samples;
  if(test==='wrongInput'){
    if(a)data[0].info.fixtures[15].hash='0'.repeat(64);else data.hashes[15]='0'.repeat(64);
  }
  if(test==='duplicatePair'){
   for(const r of rows.filter(r=>r.block===0&&r.pair===1))r.pair=0;
  }
  if(test==='zeroGeometry')for(const r of rows){r.parts=0;r.draws=0;if(a)r.submittedIndices=0}
  if(test==='reportedFault'){
   if(a)data.at(-1).complete=false;else data.errors.push('controlled test');
  }
  fs.writeFileSync(sample,a?data.map(x=>JSON.stringify(x)).join('\n'):JSON.stringify(data));
  const child=spawnSync(process.execPath,[path.join(folder,a?'stats.mjs':'analyze.cjs'),sample],{encoding:'utf8'});
  const row={id,test,analysisAccepted:child.status===0};
  if(test==='original'&&child.status!==0)throw Error(child.stderr.slice(0,600));
  if(!a){
   const check=spawnSync(process.execPath,[path.join(tmp,'verify.mjs'),sample],{input:'{"nonce":"audit"}',encoding:'utf8'});
   row.aeVerifierAccepted=JSON.parse(check.stdout).pass;
   const strict=spawnSync(process.execPath,[path.join(__dirname,'strict.mjs'),sample],{input:'{"nonce":"audit"}',encoding:'utf8'});
   row.strictAccepted=JSON.parse(strict.stdout).pass;
   assert.equal(row.strictAccepted,test==='original');
  }
  results.push(row);
 }
 fs.unlinkSync(sample);
 if(!a)fs.unlinkSync(path.join(tmp,'verify.mjs'));
 fs.rmdirSync(tmp);
}
console.table(results);assert.deepEqual(results,require('./negative.json'));
