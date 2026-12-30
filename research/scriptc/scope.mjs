import {chromium} from 'playwright'
import {readFileSync,writeFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {buildServer} from '../../../krakSDR_sim/apps/lab/server.mjs'
import {tone,decode} from '../../../krakSDR_sim/services/iq-ingest/formats.mjs'
import {spectrum} from '../../../krakSDR_sim/packages/rf-dsp/index.mjs'
const cfg={channels:4,samples:16384,format:'ci16le',sampleRateHz:2400000}
const input=decode(tone(cfg),cfg)
const reference=spectrum({...cfg,data:input}).power
writeFileSync('dist/iq.bin',input)
writeFileSync('dist/power.bin',new Uint8Array(reference.buffer))
const app=buildServer()
const url=await app.listen({host:'127.0.0.1',port:0})
const browser=await chromium.launch({channel:'msedge'})
try{
 const page=await browser.newPage({viewport:{width:1440,height:950}})
 page.on('pageerror',e=>console.log(e.message))
 await page.route('**/app.js',async route=>{
  const res=await route.fetch()
  await route.fulfill({response:res,body:(await res.text())+`
window.rfPaint=(levels,offset)=>{
 const prev=result
 result={sample_rate_hz:2400000,received_spectrum:{level_db:levels,offset_hz:offset,unit:'dB'}}
 try{drawRf()}finally{result=prev}
}`})
 })
 await page.goto(url)
 await page.waitForFunction(()=>window.rfPaint!==undefined,null,{timeout:10000})
 const src=stripTypeScriptTypes(readFileSync('dist/abi.ts','utf8')).replace('export function','function')
 const result=await page.evaluate(async ({src,b64,data,ref})=>{
  const canvas=document.querySelector('#rf-spectrum')
  for(let el=canvas;el;el=el.parentElement){el.hidden=false;if(getComputedStyle(el).display==='none')el.style.display='block'}
  const {width,height}=canvas.getBoundingClientRect()
  if(width<100||!height)throw Error('hidden canvas')
  const bytes=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0))
  const iq=bytes(data),expected=new Float64Array(bytes(ref).buffer)
  const mod=await WebAssembly.compile(bytes(b64))
  let mem
  const dv=()=>new DataView(mem.buffer)
  const instance=new WebAssembly.Instance(mod,{scriptc:{panic(){throw Error('panic')}},wasi_snapshot_preview1:{
   environ_get:()=>0,environ_sizes_get:(a,b)=>{dv().setUint32(a,0,true);dv().setUint32(b,0,true);return 0},
   clock_time_get:(id,p,a)=>{dv().setBigUint64(a,BigInt(Math.round(performance.now()*1e6)),true);return 0},
   proc_exit:c=>{throw Error('exit '+c)}
  }})
  const e=instance.exports
  mem=e.memory
  e._initialize();e.rf_init()
  const ptr=e.scriptc_alloc(iq.length),out=e.scriptc_alloc(8)
  function wasm(){
   new Uint8Array(mem.buffer,ptr,iq.length).set(iq)
   e.rf_power(ptr,iq.length,out,out+4)
   const start=dv().getUint32(out,true),len=dv().getUint32(out+4,true)
   if(len!==131072)throw Error('length '+len)
   const powers=new Float64Array(mem.buffer.slice(start,start+len))
   e.rf_collect()
   return powers
  }
  const js=new Function('input',src.replace('Buffer.from(input)','new DataView(input.buffer)').replaceAll('iq.length','iq.byteLength')
    .replaceAll('iq.readFloatLE(byte)','iq.getFloat32(byte,true)').replaceAll('iq.readFloatLE(byte + 4)','iq.getFloat32(byte+4,true)')
    .split(/const out\s*=/)[0]+' return power;} return powerSpectrum(input)')
  const offset=Array.from(expected,(_,i)=>(i-8192)*2400000/16384)
  const rows=[]
  let worst=0
  for(let r=-1;r<10;r++)for(const type of r%2?['js','wasm']:['wasm','js']){
    for(let i=0;i<10;i++){
     await new Promise(requestAnimationFrame)
     const t=performance.now(),p=type==='js'?js(iq):wasm(),t1=performance.now()
     const levels=Array.from(p,x=>10*Math.log10(Math.max(1e-12,x)/1e8))
     window.rfPaint(levels,offset)
     const t2=performance.now()
     for(let k=0;k<p.length;k++)worst=Math.max(worst,Math.abs(p[k]-expected[k])/Math.max(1,expected[k]))
     if(r>=0)rows.push({r,type,dsp:t1-t,total:t2-t})
    }
  }
  if(!(worst<1e-7))throw Error('diff '+worst)
  return {width,height,worst,rows}
 },{src,b64:readFileSync('dist/rf.wasm').toString('base64'),data:input.toString('base64'),ref:Buffer.from(reference.buffer).toString('base64')})
 writeFileSync('scope.json',JSON.stringify(result))
 console.log(result.width,result.height,result.worst)
 for(const type of ['js','wasm'])for(const k of ['dsp','total']){
  const a=result.rows.filter(x=>x.type===type).map(x=>x[k]).sort((a,b)=>a-b)
  console.log(type,k,a[49],a[94],a.reduce((x,y)=>x+y)/100)
 }
}finally{await browser.close();await app.close()}
