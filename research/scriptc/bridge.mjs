import {Worker} from 'node:worker_threads'
import {readFrame} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
export {invalid,readFrame,db} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
const shared=new SharedArrayBuffer(8+524288)
const state=new Int32Array(shared,0,1)
const worker=new Worker(new URL('./worker.mjs',import.meta.url),{workerData:shared,execArgv:[]})
worker.unref()
let first=true
export function spectrum(frame){
 const size=frame.samples
 if(frame.channels!==4||![4096,16384].includes(size)) throw Error('unsupported fixture')
 new Uint8Array(shared,8).set(readFrame(frame))
 Atomics.store(state,0,0)
 worker.postMessage(size)
 Atomics.wait(state,0,0,5000)
 if(Atomics.load(state,0)!==1)throw Error('native spectrum failed')
 if(first){console.error('native spectrum OK',process.env.RF_STAGE_PORT);first=false}
 const power=new Float64Array(shared,8,size).slice()
 const floor=Math.max(power.slice().sort()[size/2],1e-300)
 return {power,floor,binHz:frame.sampleRateHz/size}
}
