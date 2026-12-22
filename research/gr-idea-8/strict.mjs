import {readFileSync as read} from 'node:fs'
import {isDeepStrictEqual as same} from 'node:util'
const {nonce}=JSON.parse(read(0))
const scenarios={S0:false,S1:false,S2:false}
try{
 const {revision,hashes,checks,samples,production,errors}=JSON.parse(read(process.argv[2]||'/tmp/b.json'))
 const hashesRef=JSON.parse(read(new URL('gr8-a.json',import.meta.url))).map(m=>m.hash)
 const ref=JSON.parse(read(new URL('oracle/baseline.json',import.meta.url))).rows[0]
 const blocks=samples.length/80
 const output=ref.output.geometryBytes
 scenarios.S0=revision==='b486ed13b0d0f4cce38aa8b1f02b9b0459469343'&&same(hashes,hashesRef)&&checks.length===blocks+1&&
 checks.every(c=>c.equal===true&&c.models===16&&c.bytes===output&&c.sha256==='8689da4a0cb20284ebeb0082b5a9860d9385f9e0dd54340b0cc010370a0aa739'&&
 c.oracle.equal===true&&same(c.oracle.fingerprints,ref.fingerprints))
 const pos=x=>Number.isFinite(x)&&x>0
 scenarios.S1=Number.isInteger(blocks)&&blocks>=3&&production.length===20*blocks&&
 production.every((s,i)=>s.block===Math.floor(i/20)&&s.models===16&&s.parts===288&&s.liveBytes===output&&pos(s.ms))&&
 samples.every((s,i)=>{
  const block=Math.floor(i/80),pair=Math.floor(i/2)%40,gpu=(block+pair+i)%2===1
  const t=s.timestamps.slice(0,gpu?4:2).map(BigInt)
  return s.block===block&&s.pair===pair&&s.mode===(gpu?'gpu':'cpu')&&s.models===16&&s.parts===288&&s.total===75792&&s.draws===960&&
    pos(s.ms)&&pos(s.gpuMs)&&s.gpuMs<s.ms&&t.every((v,j)=>v>0n&&(!j||v>=t[j-1]))&&s.gpuMs===Number(t.at(-1)-t[0])/1e6&&
    Math.abs(s.ms-s.queuedMs-s.compileMs-s.meshMs-s.encodeMs-s.completionMs)<0.001&&
    s.copies===(gpu?1:1152)&&s.uploadBytes===(gpu?6366528:output)&&s.liveBytes===output+(gpu?s.uploadBytes:0)
 })
 scenarios.S2=Array.isArray(errors)&&errors.length===0&&samples.length>0&&samples.every(s=>s.remaining===0&&s.readbacks===0)
}catch(e){console.error(e.message)}
console.log(JSON.stringify({nonce,kind:'contract',scenarios,pass:Object.values(scenarios).every(Boolean)}))
