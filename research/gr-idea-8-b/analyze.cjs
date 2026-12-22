const assert=require('node:assert/strict')
const {samples,production,checks,hashes,errors}=JSON.parse(require('node:fs').readFileSync(process.argv[2]))
assert.deepEqual(errors,[])
assert.equal(new Set(hashes).size,16)
assert.equal(hashes.length,16)
const first=samples[0]
const blocks=[...new Set(samples.map(s=>s.block))]
assert.equal(checks.length,blocks.length+1)
assert.equal(new Set(checks.map(s=>s.sha256)).size,1)
for(const s of checks){
  assert(s.oracle.fingerprints.length===16&&new Set(s.oracle.fingerprints.map(f=>f.color)).size===16)
  assert(s.oracle.fingerprints[0].color==='41c363b6039ce4351d547edf1d8f491d66a0a1fec80ca7ce46fedb3b074d4011')
  assert(s.equal&&s.oracle.equal&&s.bytes===172*first.total&&s.models===16)
}
for(const s of [...production,...samples]){
  assert(s.models===16&&s.parts===first.parts&&s.ms>0)
  if(!s.mode){
    assert.equal(s.liveBytes,first.total*172)
    continue
  }
  assert(s.draws===first.draws&&s.total===first.total&&s.remaining===0&&s.readbacks===0)
  assert.equal(s.copies,s.mode==='gpu'?1:first.parts*4)
  assert.equal(s.uploadBytes,s.total*(s.mode==='gpu'?84:172))
  assert.equal(s.liveBytes,s.total*(s.mode==='gpu'?256:172))
  assert(s.gpuMs>0&&s.computeMs>=0&&s.drawMs>=0)
}
const quantile=(a,p=.95)=>a.slice().sort((x,y)=>x-y)[Math.ceil(a.length*p)-1]
function stats(a){
  const median=k=>quantile(a.map(s=>s[k]).filter(Number.isFinite),.5)
  return {n:a.length,p95:quantile(a.map(s=>s.ms)),p50:median('ms'),gpu50:median('gpuMs'),
    render50:median(a[0].mode?'drawMs':'renderMs'),compute50:median('computeMs'),
    heap50:median('heap'),copies:median('copies'),upload:median('uploadBytes'),live:median('liveBytes')}
}
let seed=8
function compare(rows){
  const cpu=rows.filter(s=>s.mode==='cpu'),gpu=rows.filter(s=>s.mode==='gpu')
  assert.equal(cpu.length,gpu.length)
  cpu.forEach((s,i)=>assert(s.block===gpu[i].block&&s.pair===gpu[i].pair))
  // Paired bootstrap within blocks. Descriptive only, assumes independent pairs.
  const draws=Array.from({length:3000},()=>{
    const indexes=cpu.map((s,i)=>i-i%40+Math.floor((seed=(Math.imul(seed,1664525)+1013904223)>>>0)*40/4294967296))
    return quantile(indexes.map(i=>gpu[i].ms))-quantile(indexes.map(i=>cpu[i].ms))
  })
  return {cpu:stats(cpu),gpu:stats(gpu),p95DeltaInterval:[quantile(draws,.025),quantile(draws,.975)]}
}
for(const block of blocks){
  const rows=samples.filter(s=>s.block===block)
  assert.equal(rows.length,80)
  assert.equal(production.filter(s=>s.block===block).length,20)
  rows.forEach((s,i)=>assert(s.pair===Math.floor(i/2)&&s.mode===((block+s.pair+i)%2?'gpu':'cpu')))
  console.log({block,...compare(rows),production:stats(production.filter(s=>s.block===block))})
}
console.log({pooled:compare(samples),production:stats(production)})
