import {Worker,isMainThread,parentPort} from 'node:worker_threads'
import {registerHooks} from 'node:module'
import {once} from 'node:events'
import {appendFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {tone,decode} from '../../../krakSDR_sim/services/iq-ingest/formats.mjs'
import {createSimulationJournal} from '../../../krakSDR_sim/services/execution/journal.mjs'
const cfg={channels:4,samples:16384,format:'ci16le',sampleRateHz:2400000,loHz:450500000,source:'tone'}
const path='../../../krakSDR_sim/services/'
if(!isMainThread)registerHooks({resolve(s,c,next){
 if(s==='@signalscope/rf-dsp')return {url:new URL('./once.mjs',import.meta.url).href,shortCircuit:true}
 return next(s,c)
}})
const [{acceptFrame},{findCandidate},{measureCandidate},{classify},{decide}]=await Promise.all(
 ['observation','candidate','sen','det','decision'].map(stage=>import(path+stage+'/algorithm.mjs')))
function processBlock(data,id){
 const frame=acceptFrame({...cfg,encoding:'cf32le',frameId:String(id),data:decode(data,cfg)})
 const candidate=findCandidate(frame)
 if(!candidate)return null
 const evidence=measureCandidate({frame,candidate})
 const hypotheses=classify(evidence),decision=decide(hypotheses)
 return {candidate,evidence,hypotheses,decision}
}
if(!isMainThread){
 const cache=await import('./once.mjs')
 parentPort.on('message',({id,single,input})=>{
  cache.reset(single)
  const data=typeof input==='string'?Buffer.from(JSON.parse(input).data,'base64'):Buffer.from(input)
  const result=processBlock(data,id)
  parentPort.postMessage({id,result,calls:cache.calls})
 })
 parentPort.postMessage('ready')
}else{
 const inputs=Array.from({length:16},(_,i)=>{
   const b=tone(cfg)
   if(i)for(let k=0;k<b.length;k+=2)b.writeInt16LE(b.readInt16LE(k)+((k*17+i*31+(k>>8)*i)%97)-48,k)
   return b
 })
 const refs=inputs.map((b,i)=>processBlock(b,i))
 assert(refs.every(Boolean))
 const pool=await Promise.all(Array.from({length:6},async()=>{
   const w=new Worker(new URL(import.meta.url))
   await once(w,'message')
   return w
 }))
 async function test(variant,seconds,hz,rep){
   const single=variant.includes('S'),count=variant.includes('P')?pool.length:1
   const shared=variant.includes('M'), binary=variant.includes('B')
   const capacity=Number(process.env.QUEUE||8)
   const slots=Array.from({length:count+capacity},()=>new SharedArrayBuffer(inputs[0].length))
   const idle=pool.slice(0,count),pending=new Map(),queue=[],journal=createSimulationJournal()
   let offered=0,drops=0,done=0,peak=0,calls=0
   const delays=[],start=performance.now(),goal=Math.floor(seconds*hz)
   return new Promise(resolve=>{
    function dispatch(){
     while(queue.length&&idle.length){
       const job=queue.shift(),w=idle.pop()
       pending.set(w,job)
       w.postMessage({id:job.id,single,input:job.input})
     }
     if(offered===goal&&!pending.size&&!queue.length){
       clearInterval(timer)
       const elapsed=performance.now()-start
       for(const w of pool)w.off('message',receive)
       delays.sort((a,b)=>a-b)
       assert.equal(done+drops,goal)
       const row={variant,capacity,rep,seconds,hz,offered,done,drops,calls,peak,elapsed,fps:done*1000/elapsed,p50:delays[Math.ceil(done*.5)-1],p99:delays[Math.ceil(done*.99)-1],max:delays.at(-1)}
       if(rep>=0){appendFileSync(process.argv[3]||'flow.ndjson',JSON.stringify(row)+'\n');console.log(variant,rep,done,drops,row.fps.toFixed(2),row.p99.toFixed(2))}
       resolve()
     }
    }
    function receive({id,result,calls:n}){
      const job=pending.get(this)
      assert.equal(job.id,id)
      assert.equal(n,single?1:2)
      const ref=refs[id%inputs.length]
      for(const key of Object.keys(ref))assert.equal(result[key].frameId,String(id))
      for(const key of Object.keys(ref))result[key].frameId=ref[key].frameId
      assert.deepEqual(result,ref)
      result.decision.frameId=String(id)
      journal.record(result.decision,{runId:String(id)})
      calls+=n;done++
      delays.push(performance.now()-job.at)
      if(shared)slots.push(job.input)
      pending.delete(this);idle.push(this);dispatch()
    }
    for(const w of pool)w.on('message',receive)
    const timer=setInterval(()=>{
      const due=Math.min(goal,Math.floor((performance.now()-start)*hz/1000))
      while(offered<due){
       const id=++offered
       if(queue.length>=capacity&&!idle.length){drops++;continue}
       const b=inputs[id%inputs.length]
       let input
       if(shared){input=slots.pop();new Uint8Array(input).set(b)}
       else input=binary?b.buffer:JSON.stringify({data:b.toString('base64')})
       assert(!binary||input.byteLength===b.length)
       queue.push({id,input,at:start+1000*id/hz})
       if(idle.length)dispatch()
       peak=Math.max(peak,queue.length)
      }
      if(offered===goal)clearInterval(timer)
    },1)
   })
 }
 const mode=process.argv[2]
 await test('SPM',1,200,-1)
 if(mode==='soak'){
   for(let i=0;i<10;i++){
     await test('SPM',5,200,i)
     await test('SPM',60,2400000/16384,i)
   }
 }else{
   const variants=['J','SJ','B','PJ','SB','SPJ','PB','SPB','M','SM','PM','SPM']
   for(let r=0;r<(mode==='matrix'?10:1);r++){
    for(let i=0;i<variants.length;i++)await test(variants[(i+r)%variants.length],mode==='matrix'?2:0.5,320,r)
   }
 }
 for(const w of pool)await w.terminate()
}
