import {registerHooks} from 'node:module'
import {appendFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
registerHooks({resolve(s,ctx,next){
 if(s==='@signalscope/rf-dsp')return {url:new URL('./live-dsp.mjs',import.meta.url).href,shortCircuit:true}
 if(s==='./stream.mjs'&&ctx.parentURL.endsWith('/iq-ingest/index.mjs'))return {url:new URL('./live-stream.mjs',import.meta.url).href,shortCircuit:true}
 return next(s,ctx)
}})
const {openPool,closePool,options}=await import('./live-stream.mjs')
const {buildIngest}=await import('../../../krakSDR_sim/services/iq-ingest/index.mjs')
const {buildServer}=await import('../../../krakSDR_sim/apps/lab/server.mjs')
const ingest=buildIngest()
process.env.IQ_INGEST_URL=await ingest.listen({host:'127.0.0.1',port:0})
const app=buildServer()
const url=await app.listen({host:'127.0.0.1',port:0})
async function run(rep,seconds,hz,capacity){
 options.hz=hz
 const config={channels:4,samples:16384,format:'ci16le',sampleRateHz:2400000,loHz:450500000,source:'tone',linkMbps:1000,seconds,capacity}
 const res=await fetch(url+'/api/iq/start',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(config)})
 const first=await res.json()
 assert(res.ok,JSON.stringify(first))
 await wait(seconds*1000)
 for(let t=0;t<500;t++){
   const row=await (await fetch(url+'/api/iq/status')).json()
   assert.equal(row.id,first.id)
   if(row.state==='done'){
     for(const k of ['sent','executed','verified','nativeCalls'])assert.equal(row[k],row.processed)
     assert.equal(row.offered,Math.floor(seconds*(hz||2400000/16384)))
     assert.equal(row.offered,row.processed+row.linkDrops+row.queueDrops)
     row.rep=rep
     console.log(rep,seconds,capacity,row.offered,row.processed,row.processedFps.toFixed(2),row.p99.toFixed(2),row.highWater)
     if(rep>=0)appendFileSync(process.argv[3]||'live.ndjson',JSON.stringify(row)+'\n')
     return
   }
   await wait(20)
 }
 throw Error('drain timeout')
}
openPool()
try{
 await run(-1,2,200,32)
 if(process.argv[2]==='soak'){
   for(let i=0;i<10;i++){
     await run(i,5,200,32)
     await run(i,60,0,32)
   }
 }
}finally{closePool();await app.close();await ingest.close()}
