import {Stream as Original} from '../../../krakSDR_sim/services/iq-ingest/stream.mjs'
import {decode,tone} from '../../../krakSDR_sim/services/iq-ingest/formats.mjs'
import {spectrum} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
import {createSimulationJournal} from '../../../krakSDR_sim/services/execution/journal.mjs'
import {acceptFrame} from '../../../krakSDR_sim/services/observation/algorithm.mjs'
import {findCandidate} from '../../../krakSDR_sim/services/candidate/algorithm.mjs'
import {measureCandidate} from '../../../krakSDR_sim/services/sen/algorithm.mjs'
import {decide} from '../../../krakSDR_sim/services/decision/algorithm.mjs'
import {classify} from '../../../krakSDR_sim/services/det/algorithm.mjs'
import {spectra} from './live-dsp.mjs'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const idle=[],journal=createSimulationJournal()
const config={channels:4,samples:16384,format:'ci16le',sampleRateHz:2400000,loHz:450500000,source:'tone'}
const iq=decode(tone(config),config)
const expected=spectrum({...config,data:iq})
const bytes=Buffer.from(expected.power.buffer)
export const options={hz:0}
export function openPool(){
 for(let i=0;i<4;i++){
   const p=spawn(fileURLToPath(new URL('./dist/spectrum.exe',import.meta.url)),[],{windowsHide:true,stdio:['pipe','pipe','inherit']})
   const result=Buffer.alloc(131072)
   let pos=0,callback
   p.stdout.on('data',chunk=>{
     pos+=chunk.copy(result,pos)
     if(pos===result.length){pos=0;callback(result)}
   })
   p.on('exit',code=>{if(code)throw Error('native exit '+code)})
   idle.push({p,run(data,cb){
     callback=cb
     const head=Buffer.alloc(4)
     head.writeUInt32LE(16384)
     p.stdin.write(head)
     p.stdin.write(data)
   }})
 }
}
export function closePool(){for(const w of idle)w.p.stdin.end()}
export class Stream extends Original {
 constructor(c,send){
   super(c,send)
   assert.equal(this.rate.bytes,262144)
   if(options.hz)this.rate.fps=options.hz
   this.order=[]
   this.delays=[]
   this.stats.verified=0
   this.stats.nativeCalls=0
   this.stats.executed=0
   this.stats.nextSeq=1
 }
 enqueue(seq,data,at){
   this.queue.push({seq,data,at})
   this.stats.highWater=Math.max(this.queue.length,this.stats.highWater)
   this.pump()
 }
 pump(){
   const s=this.stats
   while(this.queue.length&&idle.length&&this.order.length<12){
     const job=this.queue.shift(),worker=idle.pop()
     this.order.push(job)
     this.busy=true
     const frame=acceptFrame({...config,frameId:this.id+'-'+job.seq,encoding:'cf32le',data:decode(job.data,config)})
     s.sent++;s.nativeCalls++
     worker.run(frame.data,raw=>{
       assert(raw.equals(bytes),'power mismatch')
       const power=new Float64Array(raw.buffer,raw.byteOffset,16384)
       const floor=Math.max(power.slice().sort()[8192],1e-300)
       assert.equal(floor,expected.floor)
       const item={power,floor,binHz:config.sampleRateHz/16384,reads:0}
       spectra.set(frame,item)
       const candidate=findCandidate(frame)
       const evidence=measureCandidate({frame,candidate})
       const hypotheses=classify(evidence)
       job.command=decide(hypotheses)
       assert.equal(item.reads,2)
       assert.equal(job.command.frameId,frame.frameId)
       assert.equal(candidate.frequencyHz,config.loHz+150000)
       assert.equal(job.command.profile,'cw_generator')
       s.verified++
       idle.push(worker)
       while(this.order[0]?.command){
         const done=this.order.shift()
         assert(done.seq>=s.nextSeq)
         s.gaps+=done.seq-s.nextSeq
         s.nextSeq=done.seq+1
         journal.record(done.command,{runId:done.command.frameId})
         s.executed++
         const latency=performance.now()-done.at
         this.delays.push(latency)
         s.processed++
         s.latencyMs+=(latency-s.latencyMs)/s.processed
       }
       this.busy=this.order.length>0
       this.pump()
       if(!this.running&&!this.busy)this.finish()
     })
   }
 }
 finish(){
   this.delays.sort((a,b)=>a-b)
   for(const p of [50,95,99,100])this.stats['p'+p]=this.delays[Math.ceil(this.delays.length*p/100)-1]
   super.finish()
 }
 snapshot(){
   const r=super.snapshot()
   return {...r,outputMbps:r.sent*524288*8/1000/r.elapsedMs}
 }
}
