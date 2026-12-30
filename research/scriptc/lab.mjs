import {spawn} from 'node:child_process'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {createWriteStream} from 'node:fs'
const root=resolve(process.env.LAB || '../../../krakSDR_sim')
const req=createRequire(resolve(root,'package.json'))
const env={...process.env,PORT:'27100',IQ_PORT:'27107',RF_STAGE_BASE_PORT:'27101',RF_GRPC_BASE_PORT:'27201',RF_GRPC_ENABLED:'1'}
const {stages,stagePort}=req('@signalscope/rf-contracts')
const children=[],log=createWriteStream('dist/lab.log')
log.setMaxListeners(24)
const native=process.argv.includes('--native')
function start(file,extra={},args=[]){
 const flags=native && [27102,27103].includes(Number(extra.RF_STAGE_PORT))?['--import',new URL('./hook.mjs',import.meta.url).href]:[]
 console.log(file,flags)
 const p=spawn(process.execPath,[...flags,file,...args],{cwd:root,env:{...env,...extra},windowsHide:true})
 children.push(p)
 p.stdout.pipe(log,{end:false})
 p.stderr.pipe(log,{end:false})
 return p
}
try{
 for(const stage of stages) start(req.resolve('@signalscope/'+stage),{RF_STAGE_PORT:String(stagePort(stage,env))})
 start('services/iq-ingest/index.mjs')
 start(req.resolve('@signalscope/lab'))
 await wait(3000)
 if(children.some(p=>p.exitCode!==null)) throw Error('see dist/lab.log')
 const test=start('scripts/bench-iq.mjs',{},[resolve((native?'native-':'lab-')+Date.now()+'.json')])
 test.stdout.on('data',d=>process.stdout.write(d))
 await new Promise((ok,fail)=>test.on('exit',code=>code===0?ok():fail(Error('bench failed'))))
} finally {for(const p of children) if(p.exitCode===null)p.kill()}
