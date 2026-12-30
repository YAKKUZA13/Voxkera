import {chromium} from 'playwright'
import {readFileSync,writeFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import assert from 'node:assert/strict'
const browser=await chromium.launch({channel:'msedge'})
try{
 const page=await browser.newPage()
 await page.route('http://localhost/**',r=>r.fulfill({contentType:'text/html',body:'<body/>',headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}}))
 await page.goto('http://localhost/')
 const data=await page.evaluate(async ({src,b64})=>{
   const bytes=Uint8Array.from(atob(b64),c=>c.charCodeAt(0))
   const t=performance.now()
   const mod=await WebAssembly.compile(bytes)
   const result={compileMs:performance.now()-t,isolated:crossOriginIsolated,js:[],wasi:[],copies:[]}
   const js=new Function('console',src)
   function run(){
     let output='',mem
     const dv=()=>new DataView(mem.buffer)
     const sizes=(a,b)=>{dv().setUint32(a,0,true);dv().setUint32(b,0,true);return 0}
     const wasi={
       args_get:()=>0,args_sizes_get:sizes,environ_get:()=>0,environ_sizes_get:sizes,
       fd_close:()=>0,fd_fdstat_get:()=>8,fd_prestat_get:()=>8,fd_prestat_dir_name:()=>8,fd_seek:()=>70,
       clock_time_get:(id,p,a)=>{dv().setBigUint64(a,BigInt(Math.round(performance.now()*1e6)),true);return 0},
       fd_write:(fd,p,n,w)=>{
         let count=0
         for(let j=0;j<n;j++,p+=8){
           const a=dv().getUint32(p,true),len=dv().getUint32(p+4,true)
           output+=new TextDecoder().decode(new Uint8Array(mem.buffer,a,len))
           count+=len
         }
         dv().setUint32(w,count,true);return 0
       },proc_exit:code=>{throw code}
     }
     const instance=new WebAssembly.Instance(mod,{wasi_snapshot_preview1:wasi})
     mem=instance.exports.memory
     try{instance.exports._start()}catch(e){if(e!==0)throw e}
     return output.trim().split(/\s+/).map(Number)
   }
   for(let i=0;i<4;i++){
     const a=[]
     if(i%2===0)result.wasi.push(run())
     js({log:v=>a.push(v)})
     result.js.push(a)
     if(i%2)result.wasi.push(run())
   }
   const memory=new WebAssembly.Memory({initial:8})
   for(const size of [131072,524288]){
     const a=new Uint8Array(size),b=new Uint8Array(memory.buffer,0,size),c=new Uint8Array(size)
     for(let j=0;j<21;j++){
       const start=performance.now()
       for(let i=0;i<100;i++){a[0]=i;b.set(a);c.set(b)}
       if(c[0]!==99)throw Error('copy')
       if(j)result.copies.push([size,(performance.now()-start)*10])
     }
   }
   return result
 },{src:stripTypeScriptTypes(readFileSync('dist/bench.ts','utf8')),b64:readFileSync('dist/bench.wasm','base64')})
 const refs=JSON.parse(readFileSync('measurements.json'))[0].values
 for(const key of ['js','wasi'])for(const j of [0,201,402]){
   const ms=data[key].flatMap(a=>{
     assert.equal(a.length,603)
     assert(Math.abs(a[j]-refs[j])<1e-6,[j,a[j],refs[j]])
     return a.slice(j+1,j+201)
   }).sort((a,b)=>a-b)
   console.log(key,j,ms[399],ms[759],ms[791],800000/ms.reduce((a,b)=>a+b))
 }
 console.log(data.compileMs,data.isolated)
 writeFileSync('browser.json',JSON.stringify(data))
}finally{await browser.close()}
