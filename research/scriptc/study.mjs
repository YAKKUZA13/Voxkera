import {readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const raw=f=>readFileSync(f,'utf8').trim()
const json=f=>JSON.parse(raw(f+'.json'))
const rows=f=>raw(f+'.ndjson').split(/\r?\n/).map(x=>JSON.parse(x))
const sum=a=>a.reduce((x,y)=>x+y,0)
const mean=a=>sum(a)/a.length
const median=a=>{const s=a.toSorted((a,b)=>a-b);return (s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2}
const round=x=>Math.round(x*1000)/1000
function stats(a){
 assert(a.length&&a.every(Number.isFinite))
 return {median:round(median(a)),min:round(Math.min(...a)),max:round(Math.max(...a)),mean:round(mean(a))}
}
function repeats(a){
 assert.deepEqual(a.map(r=>r.rep).toSorted((a,b)=>a-b),Array.from({length:10},(_,i)=>i))
}
function summary(a,key){
 const o={}
 for(const k of new Set(a.map(key))){
   const records=a.filter(row=>key(row)===k)
   repeats(records)
   o[k]=stats(records.map(r=>mean(r.times)))
 }
 return o
}
const data={}
const vectors=json('vectors')
assert.equal(vectors.length,60)
assert(vectors.every(r=>r.exactBins===16384))
data.extraBins=sum(vectors.map(r=>r.exactBins))
data.wireUs=summary(json('wire'),r=>r.bytes+'-'+r.mode)
data.transportMs=summary(json('transport'),r=>r.affinity+'-'+r.mode)
data.affinityMs=summary(json('cores').rows,r=>r.group)
data.twiddleMs=summary(json('twiddle'),r=>r.mode+'-'+r.version)
const scope=json('scope')
assert(scope.worst<1e-7)
data.browserMs={}
for(const type of ['js','wasm'])for(const key of ['dsp','total']){
 data.browserMs[type+'-'+key]=stats(Array.from({length:10},(_,r)=>{
   const a=scope.rows.filter(row=>row.type===type&&row.r===r)
   assert.equal(a.length,10)
   return mean(a.map(row=>row[key]))
 }))
}
function group(a){
 repeats(a)
 return {offered:sum(a.map(r=>r.offered)),done:sum(a.map(r=>r.done)),drops:sum(a.map(r=>r.drops)),fps:stats(a.map(r=>r.fps)),p50:stats(a.map(r=>r.p50)),p99:stats(a.map(r=>r.p99))}
}
function flow(f){
 const a=rows(f),out={}
 for(const row of a){
  assert.equal(row.done+row.drops,row.offered)
  assert.equal(row.calls,row.done*(row.variant.includes('S')?1:2))
 }
 for(const v of new Set(a.map(r=>r.variant+'-'+r.hz))){
  out[v]=group(a.filter(r=>r.variant+'-'+r.hz===v))
 }
 return out
}
data.worker=flow('acceptance')
data.matrix=flow('matrix')
assert.equal(Object.keys(data.matrix).length,12)
const live=rows('live')
assert.equal(live.length,20)
for(const r of live){
 const c=r.config
 assert.deepEqual([c.channels,c.format,c.sampleRateHz,c.samples,c.capacity],[4,'ci16le',2400000,16384,32])
 assert.equal(r.state,'done')
 for(const k of ['sent','executed','verified','nativeCalls'])assert.equal(r[k],r.processed)
 assert.equal(r.offered,r.processed+r.linkDrops+r.queueDrops+r.errors)
 assert.equal(r.offered,c.seconds===60?8789:1000)
 assert.equal(r.rate.fps,c.seconds===60?146.484375:200)
 assert(r.inputMs>=c.seconds*1000-1)
}
for(const [sec,key] of [[5,'headroom'],[60,'nominal']]){
 const a=live.filter(r=>r.config.seconds===sec)
 data[key]={...group(a.map(r=>({...r,done:r.processed,drops:r.offered-r.processed,fps:r.processedFps}))),
  peakQueue:Math.max(...a.map(r=>r.highWater)),worstMs:Math.max(...a.map(r=>r.p100)),
  errors:sum(a.map(r=>r.errors)),gaps:sum(a.map(r=>r.gaps)),verified:sum(a.map(r=>r.verified))}
}
data.pass=data.headroom.fps.min>=146.5&&data.nominal.drops===0&&live.every(r=>!r.errors&&!r.gaps&&!r.linkDrops&&!r.queueDrops)
writeFileSync('study.json',JSON.stringify(data,null,2)+'\n')
console.log('PASS',data.pass,data.nominal,data.headroom)
console.table(Object.fromEntries(Object.entries(data.matrix).map(([v,r])=>[v,{...r.fps,drops:r.drops}])))
console.log(data.browserMs,data.twiddleMs)
