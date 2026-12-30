import {spectrum} from './bridge.mjs'
import {spectrum as reference} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
import assert from 'node:assert/strict'
for(const samples of [4096,16384]){
 const data=Buffer.alloc(samples*32)
 for(let i=0;i<data.length;i+=4)data.writeFloatLE(Math.sin(i/15)+Math.sin(i*i/77),i)
 const frame={data,channels:4,samples,sampleRateHz:2400000}
 const a=spectrum(frame),b=reference(frame)
 const err=Math.max(...a.power.map((x,i)=>Math.abs(x-b.power[i])/Math.max(1,b.power[i])))
 console.log(samples,err,a.floor,b.floor)
 assert(err<1e-8)
}
