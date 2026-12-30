import {readFileSync,writeFileSync,statSync} from 'node:fs'
import {cpus} from 'node:os'
import assert from 'node:assert/strict'
const rows=JSON.parse(readFileSync('measurements.json','utf8'))
const tests=['mesh','iq','fft']
const summary={}
for(const name of ['node','bun','scriptc','rust']){
  const runs=rows.filter(r=>r.name===name)
  assert.equal(runs.length,4)
  const skip=Number(name==='rust')
  summary[name]={peakMiB:Math.max(...runs.map(r=>r.peak))/1048576}
  for(let i=skip;i<3;i++){
    const start=(i-skip)*201
    const ref=rows[0].values[i*201]
    const ms=runs.flatMap(({values})=>{
      assert.equal(values.length,201*(3-skip))
      assert(Math.abs(values[start]-ref)<=(i===2?1e-6:0))
      return values.slice(start+1,start+201)
    }).sort((a,b)=>a-b)
    assert(ms.every(t=>t>0))
    const rate=800000/ms.reduce((a,b)=>a+b)
    summary[name][tests[i]]={p50:ms[399],p95:ms[759],p99:ms[791],perSec:rate,
      ...(i?{MSamples:rate*16384/1e6,inputGBs:rate*16384*(i===1?8:4)/1e9}:{})}
  }
}
console.log(summary)
writeFileSync('results.json',JSON.stringify({cpu:cpus()[0].model,node:process.version,exeBytes:statSync('dist/bench.exe').size,summary},null,2)+'\n')
