import {readFileSync,readdirSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const get=f=>JSON.parse(readFileSync(f))
const files=readdirSync('.').filter(f=>/^(native|lab)-\d+.json$/.test(f)).sort()
const base=files.filter(f=>f.startsWith('lab-')).map(get)
const native=files.filter(f=>f.startsWith('native-')).map(get)
assert(base.length&&native.length)
const mean=a=>a.reduce((x,y)=>x+y)/a.length
const rows=base[0].runs.map(({config},i)=>{
 function stats(group){
   const runs=group.map(g=>g.runs[i])
   for(const r of runs){
     assert.deepEqual(r.config,config)
     assert.equal(r.errors,0)
     assert.equal(r.offered,r.processed+r.linkDrops+r.queueDrops)
   }
   return {
     fps:runs.map(r=>r.processedFps),meanFps:mean(runs.map(r=>r.processedFps)),
     latency:mean(runs.map(r=>r.latencyMs)),queueDrops:mean(runs.map(r=>r.queueDrops)),linkDrops:runs[0].linkDrops,
     lostPct:100*(1-mean(runs.map(r=>r.processed/r.offered))),
     stagesMs:Object.fromEntries(Object.keys(runs[0].stages).map(k=>[k,mean(runs.map(r=>r.stages[k].totalMs/r.stages[k].count))]))
   }
 }
 const js=stats(base),exe=stats(native)
 const delta=100*(exe.meanFps/js.meanFps-1)
 console.log(config.samples,config.sampleRateHz,config.format,...[js.meanFps,exe.meanFps,delta,js.lostPct,exe.lostPct,js.latency,exe.latency].map(x=>x.toFixed(2)))
 return {config,js,exe,delta}
})
writeFileSync('comparison.json',JSON.stringify({files,rows},null,2))
