import {writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {decode} from '../../../krakSDR_sim/services/iq-ingest/formats.mjs'
import {spectrum} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
import {spectrum as native} from './bridge.mjs'
import {findCandidate} from '../../../krakSDR_sim/services/candidate/algorithm.mjs'
import {measureCandidate} from '../../../krakSDR_sim/services/sen/algorithm.mjs'
import {classify} from '../../../krakSDR_sim/services/det/algorithm.mjs'
import {decide} from '../../../krakSDR_sim/services/decision/algorithm.mjs'
let seed=12345678
function noise(){
 seed=(Math.imul(seed,1664525)+1013904223)>>>0
 return Math.floor(seed/65536)-32768
}
const cfg={channels:4,samples:16384,format:'ci16le',sampleRateHz:2400000,loHz:450500000}
const results=[]
for(let r=0;r<10;r++)for(const type of ['silence','impulse','noise','offbin','am','clipped']){
 const data=Buffer.alloc(cfg.samples*16)
 for(let channel=0;channel<4;channel++)for(let i=0;i<cfg.samples;i++){
  const theta=2*Math.PI*(256+73*r+(type==='offbin'?0.317:0))*i/cfg.samples+.15*channel
  const gain=type==='am'?15500*(1+.73*Math.cos(2*Math.PI*(35+r)*i/cfg.samples)):type==='clipped'?53000:25000
  const offset=(channel*cfg.samples+i)*4
  for(let k=0;k<2;k++){
   let x=gain*(k?Math.sin(theta):Math.cos(theta))+noise()*.003
   if(type==='silence')x=0
   if(type==='noise')x=noise()
   if(type==='impulse')x=i===350+r?32000:0
   data.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(x))),offset+2*k)
  }
 }
 const frame={...cfg,frameId:type+'-'+r,data:decode(data,cfg)}
 const a=spectrum(frame),b=native(frame)
 assert(Buffer.from(a.power.buffer).equals(Buffer.from(b.power.buffer)))
 assert.equal(a.floor,b.floor)
 assert.equal(a.binHz,b.binHz)
 const candidate=findCandidate(frame)
 const command=candidate?decide(classify(measureCandidate({frame,candidate}))):null
 results.push({type,rep:r,exactBins:a.power.length,profile:command?.profile??null})
}
writeFileSync('vectors.json',JSON.stringify(results,null,2))
console.log(results.length,results.reduce((a,b)=>a+b.exactBins,0))
