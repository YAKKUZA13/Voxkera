const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const inputs=require('./gr8-a.json').map(m=>m.hash);
const q=(xs,p=.5)=>xs.toSorted((a,b)=>a-b)[Math.ceil(p*xs.length)-1];
const pct=(x,y)=>(y/x-1)*100;
function compute(file){
 const raw=fs.readFileSync(file,'utf8').trim();
 const a=file.endsWith('jsonl');
 const data=a?raw.split(/\r?\n/).map(x=>JSON.parse(x)):JSON.parse(raw);
 if(a)assert.ok(data.at(-1).complete);else assert.deepEqual(data.errors,[]);
 assert.deepEqual(a?data[0].info.fixtures.map(m=>m.hash):data.hashes,inputs);
 const rows=a?data.filter(r=>r.block>=0):data.samples;
 const pairs=new Map(),groups=[[],[]],orders=[0,0];
 for(const r of rows){
  const k=[r.block,r.pair].join('/'),mode=(a?[data[0].baseline??'scalar','resident']:['cpu','gpu']).indexOf(r.mode);
  assert.ok(mode>=0);
  if(!pairs.has(k)){pairs.set(k,[]);orders[mode]++}
  const pair=pairs.get(k);
  assert.equal(pair[mode],undefined);
  assert.equal(r.parts,288);assert.equal(r.quads??r.total,75792);
  const x={ms:r.inputToDoneMs??r.ms,gpu:r.gpuMs,count:r.uploads??r.copies,bytes:r.bytes??r.uploadBytes,mem:r.allocated??r.liveBytes,draws:r.draws};
  assert.ok(x.ms>0&&x.gpu>=0&&x.gpu<x.ms);
  pair[mode]=x;groups[mode].push(x);
 }
 for(const p of pairs.values())assert.ok(p[0]&&p[1]);
 const summary=groups.map(g=>{
  const {count,bytes,mem,draws}=g[0];
  for(const x of g)assert.ok(x.count===count&&x.bytes===bytes&&x.mem===mem&&x.draws===draws);
  return {count,bytes,mem,draws,p50:q(g.map(x=>x.ms)),p95:q(g.map(x=>x.ms),.95),gpu50:q(g.map(x=>x.gpu)),gpu95:q(g.map(x=>x.gpu),.95)};
 });
 const blockIds=[...new Set(rows.map(r=>r.block))];
 const blocks=blockIds.map(b=>[...pairs].filter(([k])=>k.startsWith(b+'/')).map(x=>x[1]));
 function delta(ps){return pct(...[0,1].map(m=>q(ps.map(p=>p[m].ms),.95)))}
 let seed=812;
 const boot=Array.from({length:3000},()=>delta(blocks.flatMap(()=>blocks[Math.floor(((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)*blocks.length)])));
 return {file:path.basename(file),pairs:pairs.size,orders,summary,delta95:delta([...pairs.values()]),blockDeltas:blocks.map(delta),bootstrap95:[q(boot,.025),q(boot,.975)]};
}
const results=process.argv.slice(2).map(compute);console.log(JSON.stringify(results,null,2));

