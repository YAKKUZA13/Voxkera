import fs from 'node:fs'
import assert from 'node:assert/strict'
const oracle=JSON.parse(fs.readFileSync(new URL('./evidence/oracle.json',import.meta.url)))
const input=JSON.parse(fs.readFileSync(new URL('./evidence/input.json',import.meta.url)))
const q=(xs,f=.95)=>[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*f)-1]
let seed
const rand=n=>Math.floor(n*((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32))

for(const file of process.argv.slice(2)){
  const [header,start,...lines]=fs.readFileSync(file,'utf8').trim().split('\n').map(x=>JSON.parse(x))
  seed=8391
  assert.equal(header.revision,'b486ed13b0d0f4cce38aa8b1f02b9b0459469343')
  assert.equal(header.info.fixtures.length,16)
  assert.equal(new Set(header.info.fixtures.map(x=>x.hash)).size,16)
  const baseline=header.baseline||'scalar'
  const p95Delta=pairs=>q(pairs.map(p=>p.resident))-q(pairs.map(p=>p[baseline]))
  assert(lines.pop()?.complete===true,'Incomplete run '+file)
  assert.equal(header.info.sourceHash,input.sourceHash)
  assert.deepEqual(header.info.fixtures,input.variants.map(({text,...x})=>x))
  if(header.baseline)assert.deepEqual(header.fingerprints,oracle.fingerprints)
  assert(header.info.timed&&header.info.adapter.vendor==='nvidia'&&!header.info.adapter.isFallbackAdapter)
  const end=lines.pop().verify
  for(const key of ['geometry','image'])assert.equal(start.verify[key],end[key])
  for(const v of [start.verify,end]){
    assert.equal(v.geometry,oracle.geometry)
    assert.deepEqual(v.a.manifest,oracle.manifest)
    if(header.baseline)assert(v.blocked)
  }
  assert.equal(lines.filter(x=>x.block===-1).length,6)
  const rows=lines.filter(x=>x.block>=0)
  assert.equal(rows.length,24*header.blocks)
  const pairs=Array.from({length:header.blocks},()=>Array.from({length:12},()=>({})))
  for(const [i,r] of rows.entries()){
    assert.equal(r.block,Math.floor(i/24))
    assert.equal(r.pair,Math.floor(i%24/2))
    assert.equal(r.mode,(r.block+r.pair+i)%2?'resident':baseline)
    assert.equal(r.quads,75792)
    assert.equal(r.voxels,642288)
    assert.equal(r.draws,960)
    assert.equal(r.parts,288)
    assert.equal(r.submittedIndices,r.quads*6)
    assert([baseline,'resident'].includes(r.mode))
    assert(r.at<=r.handled&&r.handled<=r.compiled&&r.compiled<=r.prepared&&r.prepared<=r.sent&&r.sent<=r.done)
    assert.equal(r.inputToDoneMs,r.done-r.at)
    const ns=r.timestampsNs.map(BigInt)
    assert(ns.every((x,i)=>x>0n&&(!i||x>=ns[i-1])))
    assert.equal(r.gpuMs,Number(ns.at(-1)-ns[0])/1e6)
    assert.equal(r.allocated,r.outputBytes+(r.mode==='resident'?r.bytes:0))
    assert.equal(r.outputBytes,172*r.quads)
    for(const k of ['parts','voxels','quads','draws','submittedIndices','outputBytes','uploads','bytes']){
      assert.equal(r[k],start.verify[r.mode===baseline?'a':'b'][k])
    }
    const p=pairs[r.block][r.pair]
    assert(!p[r.mode]&&r.inputToDoneMs>0)
    p[r.mode]=r.inputToDoneMs
    r.meshMs=r.prepared-r.compiled
    r.compileMs=r.compiled-r.handled
  }
  for(const p of pairs.flat())assert(p.resident&&p[baseline])
  console.log(file,header.hash)
  for(const mode of [baseline,'resident']){
    const xs=rows.filter(x=>x.mode===mode)
    console.log(mode,xs.length,'uploads,bytes,allocated',xs[0].uploads,xs[0].bytes,xs[0].allocated)
    for(const key of ['inputToDoneMs','compileMs','meshMs','submitMs','gpuMs','renderMs','computeMs','heapAfter']){
      const ys=xs.map(x=>x[key])
      console.log(key,...[.5,.95,1].map(f=>q(ys,f).toFixed(5)))
    }
  }
  const boot=Array.from({length:5000},()=>p95Delta(pairs.flatMap(()=>pairs[rand(pairs.length)])))
  console.log('p95 delta',p95Delta(pairs.flat()),'block bootstrap',q(boot,.025),q(boot,.975))
  console.log('per block deltas',pairs.map(p95Delta))
}
