import {Worker,isMainThread,parentPort} from 'node:worker_threads'
import {once} from 'node:events'
import {readFileSync,writeFileSync} from 'node:fs'
import {tone} from '../../../krakSDR_sim/services/iq-ingest/formats.mjs'
import assert from 'node:assert/strict'
const modes=['json','clone','transfer','shared']
const fixtures=[tone({format:'ci16le',channels:4,samples:16384}),readFileSync('dist/iq.bin')]
if(!isMainThread){
 parentPort.on('message',({id,f,data})=>{
  const b=typeof data==='string'?Buffer.from(JSON.parse(data).data,'base64'):Buffer.from(data)
  assert(b.equals(fixtures[f]))
  parentPort.postMessage(id)
 })
 parentPort.postMessage('ready')
}else{
 const worker=new Worker(new URL(import.meta.url))
 await once(worker,'message')
 const results=[]
 let id=0
 for(let r=-1;r<10;r++)for(let f=0;f<2;f++){
   const input=fixtures[f],shared=new SharedArrayBuffer(input.length)
   const frame=Uint8Array.from(input).buffer
   for(let j=0;j<modes.length;j++){
    const mode=modes[(j+r+4)%4],times=[]
    for(let i=0;i<30;i++){
     const reply=once(worker,'message')
     const t=performance.now()
     let data
     if(mode==='json')data=JSON.stringify({data:input.toString('base64')})
     if(mode==='clone')data=frame
     if(mode==='transfer')data=frame.slice(0)
     if(mode==='shared'){data=shared;new Uint8Array(shared).set(input)}
     worker.postMessage({id:++id,f,data},mode==='transfer'?[data]:[])
     const [answer]=await reply
     times.push((performance.now()-t)*1000)
     assert.equal(answer,id)
    }
    if(r>=0)results.push({rep:r,mode,bytes:input.length,times})
   }
 }
 await worker.terminate()
 writeFileSync('wire.json',JSON.stringify(results))
 for(const bytes of [262144,524288])for(const mode of modes){
   const times=results.filter(x=>x.bytes===bytes&&x.mode===mode).flatMap(x=>x.times).sort((a,b)=>a-b)
   console.log(bytes,mode,times[149],times[284])
 }
}
