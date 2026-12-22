import {check,compile,prepare} from './geometry.js'
import expansion from './expand.wgsl'
import drawing from './draw.wgsl'

const U=GPUBufferUsage,T=GPUTextureUsage,now=()=>performance.now()
const strides=[48,48,64,12], size=1024
const faults=[]
let busy=false

async function initialize(){
  const batch=await (await fetch('/input.json')).json()
  for(const v of batch.variants){
    const data=new TextEncoder().encode(v.text)
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',data))
    check(v.bytes===data.byteLength&&v.hash===Array.from(digest,x=>x.toString(16).padStart(2,'0')).join(''),'fixture')
  }
  const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'})
  check(adapter&&!adapter.info.isFallbackAdapter,'hardware')
  const timed=adapter.features.has('timestamp-query')
  const device=await adapter.requestDevice({requiredFeatures:timed?['timestamp-query']:[]})
  device.lost.then(info=>faults.push('lost '+info.message))
  device.onuncapturederror=e=>faults.push(e.error.message)
  const {queue}=device
  const screen=document.querySelector('canvas').getContext('webgpu')
  const format=navigator.gpu.getPreferredCanvasFormat()
  screen.configure({device,format,usage:T.RENDER_ATTACHMENT|T.COPY_SRC})
  const depth=device.createTexture({size:[size,size],format:'depth24plus',usage:T.RENDER_ATTACHMENT})
  const shader=device.createShaderModule({code:drawing})
  const compute=await device.createComputePipelineAsync({layout:'auto',
    compute:{module:device.createShaderModule({code:expansion}),entryPoint:'expand'}})
  const render=await device.createRenderPipelineAsync({
    layout:'auto',vertex:{module:shader,entryPoint:'vertex',
      buffers:[12,12,16].map((arrayStride,shaderLocation)=>({arrayStride,
        attributes:[{format:shaderLocation===2?'float32x4':'float32x3',offset:0,shaderLocation}]}))},
    fragment:{module:shader,entryPoint:'fragment',targets:[{format}]},
    depthStencil:{depthWriteEnabled:true,depthCompare:'less',format:'depth24plus'}
  })
  const querySet=timed&&device.createQuerySet({type:'timestamp',count:4})
  const clock=timed&&device.createBuffer({size:32,usage:U.QUERY_RESOLVE|U.COPY_SRC})
  const reading=timed&&device.createBuffer({size:32,usage:U.COPY_DST|U.MAP_READ})
  const stamp=i=>timed?{timestampWrites:{querySet,beginningOfPassWriteIndex:i,endOfPassWriteIndex:i+1}}:{}
  const mem=()=>performance.memory?.usedJSHeapSize
  async function run(mode,event,verify=false){
    check(!busy&&!faults.length,'busy/fault '+faults)
    busy=true
    const resident=mode==='resident'
    check(['resident','scalar','prepared'].includes(mode),'mode')
    const at=event?.timeStamp, handled=now()
    const heapBefore=mem()
    const owned=[]
    let uploads=0,bytes=0,allocated=0,draws=0
    const buffer=(size,usage)=>{
      allocated+=size
      const b=device.createBuffer({size,usage})
      owned.push(b)
      return b
    }
    function upload(b,data,offset=0){
      uploads++
      bytes+=data.byteLength
      queue.writeBuffer(b,offset,data)
    }
    for(const scope of ['internal','out-of-memory','validation'])device.pushErrorScope(scope)
    try{
      const {parts,voxels}=compile(batch.variants)
      const compiled=now()
      const {count,input,lut}=prepare(parts,mode)
      const prepared=now()
      const encoder=device.createCommandEncoder()
      const output=strides.map((s,i)=>buffer(count*s,(i===3?U.INDEX:U.VERTEX)|
        (resident?U.STORAGE:U.COPY_DST)|(verify?U.COPY_SRC:0)))
      if(resident){
        const src=[input,lut].map(data=>{
          const b=buffer(data.byteLength,U.COPY_DST|U.STORAGE)
          upload(b,data)
          return b
        })
        const pass=encoder.beginComputePass(stamp(0))
        pass.setPipeline(compute)
        pass.setBindGroup(0,device.createBindGroup({layout:compute.getBindGroupLayout(0),
          entries:[...src,...output].map((buffer,binding)=>({binding,resource:{buffer}}))}))
        pass.dispatchWorkgroups(Math.ceil(count/64))
        pass.end()
      }else{
        for(const part of parts)part.data.forEach((data,i)=>upload(output[i],data,part.q*strides[i]))
      }
      const target=screen.getCurrentTexture()
      const pass=encoder.beginRenderPass({...stamp(2),
        colorAttachments:[{view:target.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}],
        depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}})
      pass.setPipeline(render)
      for(let i=0;i<3;i++)pass.setVertexBuffer(i,output[i])
      pass.setIndexBuffer(output[3],'uint16')
      let submittedIndices=0
      for(const part of parts)for(const range of part.ranges){
        pass.drawIndexed(range.indexCount,1,part.q*6+range.indexStart,part.q*4,part.model)
        submittedIndices+=range.indexCount
        draws++
      }
      check(submittedIndices===count*6,'incomplete')
      pass.end()
      if(timed){
        encoder.resolveQuerySet(querySet,resident?0:2,resident?4:2,clock,0)
        encoder.copyBufferToBuffer(clock,0,reading,0,resident?32:16)
      }
      const outputBytes=count*172
      let dump
      if(verify){
        dump=buffer(outputBytes+size*size*4,U.COPY_DST|U.MAP_READ)
        let offset=0
        for(const b of output){
          encoder.copyBufferToBuffer(b,0,dump,offset,b.size)
          offset+=b.size
        }
        encoder.copyTextureToBuffer({texture:target},{buffer:dump,offset,bytesPerRow:size*4},[size,size])
      }
      queue.submit([encoder.finish()])
      const sent=now()
      await queue.onSubmittedWorkDone()
      const done=now()
      const result={timingCopyBytes:timed?(resident?32:16):0,mode,at,handled,compiled,prepared,sent,done,heapBefore,heapAfter:mem(),
        inputToDoneMs:event?done-at:null,submitMs:sent-handled,uploads,bytes,allocated,outputBytes,
        parts:parts.length,voxels,quads:count,draws,submittedIndices}
      if(timed){
        await reading.mapAsync(GPUMapMode.READ)
        const times=new BigUint64Array(reading.getMappedRange())
        const end=resident?3:1
        check(times[0]>0n&&times.slice(1,end+1).every((v,i)=>v>=times[i]),'timestamp order')
        result.timestampsNs=Array.from(times.slice(0,end+1),String)
        result.gpuMs=Number(times[end]-times[0])/1e6
        result.renderMs=Number(times[end]-times[end-1])/1e6
        result.computeMs=resident?Number(times[1]-times[0])/1e6:0
        reading.unmap()
      }
      if(verify){
        await dump.mapAsync(GPUMapMode.READ)
        result.array=new Uint8Array(dump.getMappedRange()).slice()
        dump.unmap()
        result.manifest=parts.map(({model,name,q,count,ranges})=>({model,name,q,count,ranges}))
      }
      return result
    }finally{
      for(const b of owned)b.destroy()
      for(let i=0;i<3;i++){
        const err=await device.popErrorScope()
        if(err)faults.push(err.message)
      }
      busy=false
      check(!faults.length,faults.join('\n'))
    }
  }
  window.validate=async(mode='scalar')=>{
    const a=await run(mode,null,true)
    const active=run('resident',null,true)
    let blocked=false
    try{await run(mode,null)}catch(e){blocked=e.message.startsWith('busy/fault')}
    const b=await active
    check(blocked,'concurrent ownership')
    check(JSON.stringify(a.manifest)===JSON.stringify(b.manifest),'ranges')
    check(a.array.length===b.array.length,'length')
    const visible=Array(16).fill(0)
    for(let i=0;i<a.array.length;i++){
      if(a.array[i]!==b.array[i])throw Error('byte '+i+' expected '+a.array[i]+' actual '+b.array[i])
      if(i>=a.outputBytes&&i%4!==3&&a.array[i]){
        const p=Math.floor((i-a.outputBytes)/4)
        visible[Math.floor(p%size/256)+4*Math.floor(p/size/256)]++
      }
    }
    check(visible.every(x=>x>100),'blank tile')
    const hash=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),x=>x.toString(16).padStart(2,'0')).join('')
    const geometry=await hash(a.array.subarray(0,a.outputBytes)),image=await hash(a.array.subarray(a.outputBytes))
    delete a.array
    delete b.array
    delete b.manifest
    return {a,b,geometry,image,visible,blocked}
  }
  let pending
  window.arm=mode=>{
    check(!pending&&!busy,'overlap')
    window.result=new Promise((resolve,reject)=>pending={mode,resolve,reject})
  }
  addEventListener('keydown',e=>{
    if(!pending||e.code!=='KeyD'||!e.isTrusted||e.repeat)return
    const {mode,resolve,reject}=pending
    pending=null
    run(mode,e).then(resolve,reject)
  })
  return {timed,format,size,adapter:Object.fromEntries(['vendor','architecture','device','description','isFallbackAdapter'].map(k=>[k,adapter.info[k]])),
    fixtures:batch.variants.map(({text,...x})=>x),sourceHash:batch.sourceHash,crossOriginIsolated}
}
window.start=initialize()
