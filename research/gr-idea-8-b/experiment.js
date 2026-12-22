import {readChatRecipe} from '../../examples/character/src/chat-io'
import {computeGreedyGeometry,partitionVoxelMaterials} from '@voxkera/voxel-core'
import {visitGreedy,hybridField,voxelBounds,shade,FACE_TINT_TOP,FACE_TINT_BOTTOM,FACE_TINT_SIDE,AO_FACTORS} from '../../packages/voxel-core/src/voxel-greedy'
import {compute,render} from './shaders'

function assert(ok,msg){if(!ok) throw Error(msg)}
function scalar(voxels){
  const g=computeGreedyGeometry(voxels,false)
  const {indices,ranges}=partitionVoxelMaterials(g)
  const reversed=indices.slice()
  for(let i=0;i<indices.length;i+=3){
    reversed[i+1]=indices[i+2]
    reversed[i+2]=indices[i+1]
  }
  return {count:indices.length/6,ranges,data:[new Float32Array(g.positions),new Float32Array(g.normals),
    new Float32Array(g.colors),new Uint16Array(reversed)]}
}

// Keep double-precision AO, tint and diagonal decision identical to emitQuad.
function rectangles(voxels,out,start){
  const labels=[], offsets=new Map()
  visitGreedy(voxels,false,voxelBounds(voxels),{field:hybridField},
    ({axis,layer,get},u,v,h,w,key,packed)=>{
      const sign=key%2===0?1:-1
      const own=sign>0?layer-1:layer, front=own+sign
      const {color,accent,material}=get(own,u,v)
      const tint=accent?FACE_TINT_TOP:axis!==1?FACE_TINT_SIDE:sign>0?FACE_TINT_TOP:FACE_TINT_BOTTOM
      const at=out.length
      out.push(sign*(axis+1),layer,u,v,h,w,0,labels.length,0)
      labels.push(material)
      offsets.set(material,(offsets.get(material)||0)+1)
      const f=[]
      for(let c=0;c<4;c++){
        let ao=(packed>>(2*c))&3
        if(!accent&&(h>1||w>1)){
          const du=c===1||c===2?1:-1,dv=c>=2?1:-1
          const a=u+(du>0?h-1:0),b=v+(dv>0?w-1:0)
          ao=shade(!!get(front,a+du,b),!!get(front,a,b+dv),!!get(front,a+du,b+dv))
        }
        const k=tint*AO_FACTORS[ao]
        f.push(k)
        out.push(color[0]*k,color[1]*k,color[2]*k)
      }
      out[at+6]=Number(f[0]+f[2]>f[1]+f[3])
    },0)
  let next=0
  const ranges=[...offsets.keys()].sort((a,b)=>a-b).map(material=>{
    const n=offsets.get(material),indexStart=next*6
    offsets.set(material,start+next)
    next+=n
    return {material,indexStart,indexCount:n*6}
  })
  labels.forEach((m,i)=>{
    const dest=offsets.get(m)
    out[21*(start+i)+8]=dest
    offsets.set(m,dest+1)
  })
  return {count:next,ranges}
}

window.boot=async texts=>{
  const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'})
  const device=await adapter.requestDevice({requiredFeatures:['timestamp-query']})
  const {queue}=device, errors=[]
  device.lost.then(e=>errors.push('lost '+e.message))
  device.onuncapturederror=e=>errors.push(e.error.message)
  const module=device.createShaderModule({code:render})
  const draw=await device.createRenderPipelineAsync({layout:'auto',
    vertex:{module,entryPoint:'vs',buffers:[3,3,4].map((n,shaderLocation)=>({
      arrayStride:n*4,attributes:[{offset:0,format:'float32x'+n,shaderLocation}]
    }))},fragment:{module,entryPoint:'fs',targets:[{format:'rgba8unorm'}]},
    depthStencil:{depthWriteEnabled:true,depthCompare:'less',format:'depth32float'}})
  const expand=await device.createComputePipelineAsync({layout:'auto',
    compute:{module:device.createShaderModule({code:compute}),entryPoint:'expand'}})
  const texture=format=>device.createTexture({size:[1024,1024],format,usage:GPUTextureUsage.RENDER_ATTACHMENT})
  const color=texture('rgba8unorm'), depth=texture('depth32float')
  const querySet=device.createQuerySet({type:'timestamp',count:4})
  const B=GPUBufferUsage
  const strides=[48,48,64,12]
  async function run(mode,event,check){
    assert(event.isTrusted,'synthetic')
    const start=event.timeStamp,handled=performance.now()
    const owned=[]
    let liveBytes=0,uploadBytes=0,copies=0
    function allocate(size,usage){
      const b=device.createBuffer({size,usage})
      owned.push(b)
      liveBytes+=b.size
      return b
    }
    function write(buffer,offset,data){
      queue.writeBuffer(buffer,offset,data)
      copies++
      uploadBytes+=data.byteLength
    }
    for(const filter of ['validation','out-of-memory','internal']) device.pushErrorScope(filter)
    const result={mode,queuedMs:handled-start}
    try{
      const gpu=mode==='gpu'
      const assets=texts.map(text=>{
        const r=readChatRecipe(text)
        assert(r.ok,JSON.stringify(r.errors))
        return r.asset
      })
      const compiled=performance.now()
      const parts=[],packet=[]
      let total=0,draws=0
      assets.forEach(({character},model)=>{
        function visit({name,voxels,children}){
          if(voxels.length){
            const part=gpu?rectangles(voxels,packet,total):scalar(voxels)
            assert(part.count>0&&part.count<=16384,'index width')
            parts.push({...part,model,name,start:total})
            total+=part.count
          }
          children.forEach(visit)
        }
        visit(character.root)
      })
      assert(total<2**24,'float address overflow')
      const meshed=performance.now()
      const outputs=strides.map((n,i)=>allocate(total*n,(i===3?B.INDEX:B.VERTEX)|
        (gpu?B.STORAGE:B.COPY_DST)|(check?B.COPY_SRC:0)))
      const encoder=device.createCommandEncoder()
      const stamps=i=>({querySet,beginningOfPassWriteIndex:i,endOfPassWriteIndex:i+1})
      if(gpu){
        assert(packet.length===21*total,'packet length')
        const input=allocate(packet.length*4,B.COPY_DST|B.STORAGE)
        write(input,0,new Float32Array(packet))
        const pass=encoder.beginComputePass({timestampWrites:stamps(0)})
        pass.setPipeline(expand)
        pass.setBindGroup(0,device.createBindGroup({layout:expand.getBindGroupLayout(0),
          entries:[input,...outputs].map((buffer,binding)=>({binding,resource:{buffer}}))}))
        pass.dispatchWorkgroups(Math.ceil(total/64))
        pass.end()
      }else{
        for(const part of parts) part.data.forEach((data,i)=>write(outputs[i],part.start*strides[i],data))
      }
      const pass=encoder.beginRenderPass({timestampWrites:stamps(2),
        colorAttachments:[{view:color.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}],
        depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}})
      pass.setPipeline(draw)
      outputs.slice(0,3).forEach((b,i)=>pass.setVertexBuffer(i,b))
      pass.setIndexBuffer(outputs[3],'uint16')
      for(const {model,start,ranges} of parts)for(const {indexCount,indexStart} of ranges){
        pass.drawIndexed(indexCount,1,start*6+indexStart,start*4,model)
        draws++
      }
      pass.end()
      const submitted=performance.now()
      queue.submit([encoder.finish()])
      await queue.onSubmittedWorkDone()
      const done=performance.now()
      Object.assign(result,{models:assets.length,parts:parts.length,total,draws,liveBytes,uploadBytes,copies,
        readbacks:0,ms:done-start,compileMs:compiled-handled,meshMs:meshed-compiled,encodeMs:submitted-meshed,
        completionMs:done-submitted,heap:performance.memory?.usedJSHeapSize})
      // Resolve instrumentation only after latency endpoint.
      const copy=device.createCommandEncoder()
      const resolve=allocate(32,B.QUERY_RESOLVE|B.COPY_SRC)
      const read=allocate(32+(check?total*172:0),B.COPY_DST|B.MAP_READ)
      copy.resolveQuerySet(querySet,gpu?0:2,gpu?4:2,resolve,0)
      copy.copyBufferToBuffer(resolve,0,read,0,32)
      let offset=32
      if(check)for(const b of outputs){
        copy.copyBufferToBuffer(b,0,read,offset,b.size)
        offset+=b.size
      }
      queue.submit([copy.finish()])
      await read.mapAsync(GPUMapMode.READ)
      const mapped=read.getMappedRange()
      const ts=new BigUint64Array(mapped,0,4)
      result.timestamps=Array.from(ts,String)
      result.computeMs=gpu?Number(ts[1]-ts[0])/1e6:0
      result.drawMs=Number(ts[gpu?3:1]-ts[gpu?2:0])/1e6
      result.gpuMs=Number(ts[gpu?3:1]-ts[0])/1e6
      if(check){
        result.geometry=new Uint8Array(mapped,32).slice()
        result.layout=JSON.stringify(parts.map(({data,...layout})=>layout))
      }
      read.unmap()
      return result
    }finally{
      await queue.onSubmittedWorkDone()
      while(owned.length)owned.pop().destroy()
      result.remaining=owned.length
      for(let i=0;i<3;i++){
        const error=await device.popErrorScope()
        if(error)errors.push(error.message)
      }
      assert(!errors.length,errors.join('\n'))
    }
  }
  let reference,glTest
  window.arm=(mode,check)=>{window.result=new Promise((resolve,reject)=>{
    addEventListener('keydown',e=>(mode==='babylon'?(glTest??=production(texts)).measure(e,check?reference:null):run(mode,e,check)).then(async r=>{
      if(!check||mode==='babylon')return resolve(r)
      if(mode==='cpu'){reference=r;return resolve(null)}
      assert(reference.layout===r.layout,'part or range mismatch')
      const bytes=r.geometry.length
      assert(bytes===reference.geometry.length,'different sizes')
      const bad=r.geometry.findIndex((v,i)=>reference.geometry[i]!==v)
      assert(bad===-1,'geometry mismatch at byte '+bad)
      const hash=await crypto.subtle.digest('SHA-256',r.geometry)
      reference=null
      resolve({models:r.models,bytes,equal:true,sha256:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')})
    }).catch(reject),{once:true})
  })}
  window.closeTest=async()=>{
    await queue.onSubmittedWorkDone()
    glTest?.close()
    querySet.destroy();color.destroy();depth.destroy()
    const report=errors.slice()
    device.destroy()
    return report
  }
  const {vendor,architecture,device:id,description}=adapter.info
  return {vendor,architecture,id,description,ua:navigator.userAgent}
}
// Independent current-renderer control. Only its geometry is directly comparable.
import {Engine} from '@babylonjs/core/Engines/engine.js'
import {Scene} from '@babylonjs/core/scene.js'
import {ArcRotateCamera} from '@babylonjs/core/Cameras/arcRotateCamera.js'
import {Vector3} from '@babylonjs/core/Maths/math.vector.js'
import {HemisphericLight} from '@babylonjs/core/Lights/hemisphericLight.js'
import {createCharacterAssetTemplate,getCharacterTemplateFootprint} from '../../packages/voxel-babylon/src/character-template'
import {modelFingerprint} from '../../examples/character/src/model-geometry-stats'

function production(texts){
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=1024
  const gl=canvas.getContext('webgl2',{powerPreference:'high-performance'})
  const engine=new Engine(gl,false)
  const scene=new Scene(engine)
  const camera=new ArcRotateCamera('camera',Math.PI/2,Math.PI/2,9,Vector3.Zero(),scene)
  scene.activeCamera=camera
  new HemisphericLight('batch-fill',Vector3.Up(),scene)
  void scene.defaultMaterial
  const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2')
  let copies,uploadBytes
  const original=gl.bufferData.bind(gl)
  gl.bufferData=(target,data,...rest)=>{
    if((target===gl.ARRAY_BUFFER||target===gl.ELEMENT_ARRAY_BUFFER)&&data?.byteLength){
      copies++
      uploadBytes+=data.byteLength
    }
    original(target,data,...rest)
  }
  async function measure(event,reference){
    assert(event.isTrusted,'synthetic')
    const templates=[],instances=[]
    copies=uploadBytes=0
    try{
      const assets=texts.map(text=>readChatRecipe(text).asset)
      for(const asset of assets)templates.push(createCharacterAssetTemplate(scene,asset))
      templates.forEach((t,i)=>{
        const actor=t.instantiate()
        instances.push(actor)
        actor.root.position.set((i%4-1.5)*1.4,(1.5-Math.floor(i/4))*1.25,0)
      })
      await scene.whenReadyAsync()
      const q=ext&&gl.createQuery()
      if(q)gl.beginQuery(ext.TIME_ELAPSED_EXT,q)
      scene.render()
      if(q)gl.endQuery(ext.TIME_ELAPSED_EXT)
      // A one-pixel read makes the endpoint explicit on WebGL.
      gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array(4))
      const ms=performance.now()-event.timeStamp
      const result={ms,copies,uploadBytes,readbacks:1,models:instances.length,
        liveBytes:templates.reduce((a,t)=>a+getCharacterTemplateFootprint(t).geometryBytes,0)}
      if(q){
        for(let i=0;i<100&&!gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE);i++)
          await new Promise(resolve=>setTimeout(resolve,2))
        if(gl.getQueryParameter(q,gl.QUERY_RESULT_AVAILABLE)&&!gl.getParameter(ext.GPU_DISJOINT_EXT))
          result.renderMs=gl.getQueryParameter(q,gl.QUERY_RESULT)/1e6
        gl.deleteQuery(q)
      }
      const active=scene.getActiveMeshes()
      const visible=new Set(active.data.slice(0,active.length))
      const meshes=instances.map(a=>a.root.getChildMeshes())
      assert(meshes.flat().every(m=>visible.has(m)),'inactive Babylon mesh')
      result.parts=meshes.flat().length
      if(reference){
        const layout=JSON.parse(reference.layout)
        assert(result.parts===layout.length&&result.liveBytes===reference.geometry.length,'footprint')
        const streams=[[],[],[],[]]
        for(const p of layout){
          const m=meshes[p.model].find(m=>m.name===p.name+':visual')
          const ranges=m.subMeshes.map(({materialIndex:material,indexStart,indexCount})=>({material,indexStart,indexCount}))
          assert(JSON.stringify(ranges)===JSON.stringify(p.ranges),'Babylon material ranges')
          const buffers=['position','normal','color'].map(k=>m.geometry.getVertexBuffer(k).getBuffer())
          buffers.push(m.geometry.getIndexBuffer())
          buffers.forEach((b,i)=>{
            gl.bindBuffer(gl.COPY_READ_BUFFER,b.underlyingResource)
            const data=new Uint8Array(gl.getBufferParameter(gl.COPY_READ_BUFFER,gl.BUFFER_SIZE))
            gl.getBufferSubData(gl.COPY_READ_BUFFER,0,data)
            streams[i].push(data)
          })
        }
        gl.bindBuffer(gl.COPY_READ_BUFFER,null)
        let at=0
        for(const bytes of streams.flat()){
          assert(bytes.every((v,i)=>v===reference.geometry[at+i]),'WebGL buffer mismatch '+at)
          at+=bytes.length
        }
        assert(at===result.liveBytes,'WebGL byte count')
        result.fingerprints=await Promise.all(meshes.map(modelFingerprint))
        assert(result.fingerprints.every(f=>f.geometry==='77199d58828466a1f28aeafc4a646eff33f3df22ec855a1fbfc48841417cc13f'),'golden geometry')
        assert(new Set(result.fingerprints.map(f=>f.color)).size===16,'colors collapsed')
        result.equal=true
      }
      assert(gl.getError()===gl.NO_ERROR&&!gl.isContextLost(),'WebGL error')
      return result
    }finally{
      instances.forEach(a=>a.dispose())
      templates.forEach(t=>t.dispose())
      assert(!scene.meshes.length&&!scene.geometries.length,'Babylon leak')
    }
  }
  return {measure,close:()=>engine.dispose()}
}
