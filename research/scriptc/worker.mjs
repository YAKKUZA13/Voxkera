import {spawn} from 'node:child_process'
import {workerData,parentPort} from 'node:worker_threads'
import {fileURLToPath} from 'node:url'
const state=new Int32Array(workerData,0,1)
const bytes=Buffer.from(workerData,8)
const p=spawn(fileURLToPath(new URL('./dist/spectrum.exe',import.meta.url)),[],{windowsHide:true,stdio:['pipe','pipe','inherit']})
function notify(code){Atomics.store(state,0,code);Atomics.notify(state,0)}
p.on('exit',()=>notify(-1))
let copied=0,expected=0
p.stdout.on('data',data=>{
 data.copy(bytes,copied)
 copied+=data.length
 if(copied===expected)notify(1)
})
parentPort.on('message',size=>{
 copied=0
 expected=size*8
 const input=Buffer.from(bytes.subarray(0,size*32))
 const head=Buffer.alloc(4)
 head.writeUInt32LE(size)
 p.stdin.write(head)
 p.stdin.write(input)
})
