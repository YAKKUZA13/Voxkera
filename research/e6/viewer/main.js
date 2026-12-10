import {Engine} from '@babylonjs/core/Engines/engine.js';
import {Scene} from '@babylonjs/core/scene.js';
import {ArcRotateCamera} from '@babylonjs/core/Cameras/arcRotateCamera.js';
import {Camera} from '@babylonjs/core/Cameras/camera.js';
import {Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {Color4} from '@babylonjs/core/Maths/math.color.js';
import {HemisphericLight} from '@babylonjs/core/Lights/hemisphericLight.js';
import {DirectionalLight} from '@babylonjs/core/Lights/directionalLight.js';
import {EngineInstrumentation} from '@babylonjs/core/Instrumentation/engineInstrumentation.js';
import '@babylonjs/core/Engines/Extensions/engine.query.js';
import {loadCharacterRecipe} from '@voxkera/engine-recipe';
import {compileCharacterAsset} from '@voxkera/voxel-core';
import {createCharacterAssetTemplate} from '@voxkera/voxel-babylon';
import {createBoundedRegions} from './bounded-regions.js';
const engine=new Engine(document.querySelector('canvas'),true,{preserveDrawingBuffer:true}),scene=new Scene(engine),camera=new ArcRotateCamera('camera',Math.PI/4,1.1,12,new Vector3(2.6,0,2.6),scene);
camera.mode=Camera.ORTHOGRAPHIC_CAMERA;camera.orthoTop=4;camera.orthoBottom=-4;camera.orthoLeft=-6.4;camera.orthoRight=6.4;camera.maxZ=10000;scene.clearColor=new Color4(.18,.2,.23,1);
const fill=new HemisphericLight('fill',Vector3.Up(),scene);fill.intensity=.9;const key=new DirectionalLight('key',new Vector3(-.6,-1,-.8),scene);key.intensity=.6;
const instrumentation=new EngineInstrumentation(engine);instrumentation.captureGPUFrameTime=Boolean(engine.getCaps().timerQuery);
let recording=false,frames=[],gpu=[],longTasks=[],last=0;let observer;
try{observer=new PerformanceObserver(list=>{if(recording)longTasks.push(...list.getEntries().map(entry=>({start:entry.startTime,duration:entry.duration})));});observer.observe({entryTypes:['longtask']});}catch{}
engine.runRenderLoop(()=>{const now=performance.now();if(recording&&last)frames.push(now-last);last=now;scene.render();if(recording&&instrumentation.gpuFrameTimeCounter?.count>0)gpu.push(instrumentation.gpuFrameTimeCounter.current/1e6);});
const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve)),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const quantile=(values,p)=>values.length?values.slice().sort((a,b)=>a-b)[Math.min(values.length-1,Math.ceil(values.length*p)-1)]:null;
async function visibleFrame(handles){for(let tries=0;tries<180;tries++){await tick();if(handles.every(handle=>handle.root.getChildMeshes().every(mesh=>mesh.isReady(true)))){await tick();return;}}throw new Error('Visible asset readiness timeout');}
function geometryBytes(){return scene.geometries.reduce((total,geometry)=>total+geometry.getTotalVertices()*40+(geometry.getIndices()?.length??0)*4,0);}
window.__runStreaming=async config=>{
 const{manifest,events,mode,latency,warm}=config,entries=new Map(manifest.assets.map(asset=>[asset.id,asset])),cache=new Map(),pending=new Map(),handles=new Map(),stages=[],transitions=[],prefetches=[];
 const totals={fetchMs:0,hashMs:0,parseMs:0,validateMs:0,compileMs:0,templateCpuSubmissionMs:0,instantiateMs:0,bodyBytesReceived:0,networkRequests:0,cacheHits:0,inFlightJoins:0};let peakHeap=0,peakGeometry=0,peakMeshes=0;
 const sample=()=>{peakHeap=Math.max(peakHeap,performance.memory?.usedJSHeapSize??0);peakGeometry=Math.max(peakGeometry,geometryBytes());peakMeshes=Math.max(peakMeshes,scene.meshes.length);};
 async function buildTemplate(entry,signal){const timing={id:entry.id,sha256:entry.sha256};let t=performance.now();totals.networkRequests++;const response=await fetch(`/assets/${entry.sha256}.json?delay=${latency}`,{cache:'no-store',signal});if(!response.ok)throw new Error('Asset HTTP failure');const bytes=await response.arrayBuffer();timing.fetchMs=performance.now()-t;if(bytes.byteLength!==entry.bytes||bytes.byteLength>1000000)throw new Error('Asset size mismatch');
   t=performance.now();const digest=await crypto.subtle.digest('SHA-256',bytes),hex=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');if(hex!==entry.sha256)throw new Error('Asset hash mismatch');timing.hashMs=performance.now()-t;totals.bodyBytesReceived+=bytes.byteLength;
   t=performance.now();const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),json=JSON.parse(text);timing.parseMs=performance.now()-t;
   t=performance.now();const loaded=loadCharacterRecipe(JSON.stringify(json));if(!loaded.ok)throw new Error(JSON.stringify(loaded.errors));timing.validateMs=performance.now()-t;
   t=performance.now();const compiled=compileCharacterAsset(loaded.recipe);if(!compiled.ok)throw new Error(JSON.stringify(compiled.errors));timing.compileMs=performance.now()-t;
   signal?.throwIfAborted();t=performance.now();const template=createCharacterAssetTemplate(scene,compiled.asset);timing.templateCpuSubmissionMs=performance.now()-t;
   for(const key of ['fetchMs','hashMs','parseMs','validateMs','compileMs','templateCpuSubmissionMs'])totals[key]+=timing[key];stages.push(timing);sample();return template;
 }
 async function load(id){const entry=entries.get(id);if(!entry)throw new Error('Unknown manifest asset');const key=`${manifest.compilerIdentity.artifactSha256}:${entry.sha256}`;
  if(cache.has(key)){totals.cacheHits++;return cache.get(key);}if(pending.has(key)){totals.inFlightJoins++;return pending.get(key);}
  const promise=buildTemplate(entry).then(template=>{cache.set(key,template);return template;});
  pending.set(key,promise);try{return await promise;}finally{pending.delete(key);}
 }
 const bounded=mode==='bounded'?createBoundedRegions(manifest,buildTemplate):undefined;
 const residencySamples=[];
 async function loadAll(ids){const queue=[...new Set(ids)];await Promise.all(Array.from({length:Math.min(6,queue.length)},async()=>{while(queue.length)await load(queue.shift());}));}
 async function instantiate(items){await loadAll(items.map(item=>item.assetId));const t=performance.now();for(const item of items){if(handles.has(item.id))continue;const template=await load(item.assetId),handle=template.instantiate();handle.root.position.set(...item.position);handles.set(item.id,handle);}totals.instantiateMs+=performance.now()-t;sample();}
 if(warm&&!bounded){await loadAll(manifest.assets.map(asset=>asset.id));for(const key of Object.keys(totals))totals[key]=0;stages.length=0;}
 const start=performance.now();recording=true;last=0;frames=[];gpu=[];longTasks=[];
 try{
  if(mode==='eager')await instantiate(manifest.instances);
  for(let index=0;index<events.length;index++){
   const event=events[index],active=bounded?[]:manifest.instances.filter(item=>item.zone===event.zone),t=performance.now(),coldAtArrival=active.some(item=>!cache.has(`${manifest.compilerIdentity.artifactSha256}:${entries.get(item.assetId).sha256}`));
   const a=camera.alpha,b=camera.beta;camera.setTarget(new Vector3(event.zone*16+2.6,0,2.6));camera.alpha=a;camera.beta=b;camera.radius=12;
   let visible;
   if(bounded){visible=await bounded.activate(event.zone);residencySamples.push(bounded.stats());}
   else {
    if(mode!=='eager'){for(const[id,handle]of handles)if(!active.some(item=>item.id===id)){handle.dispose();handles.delete(id);}await instantiate(active);}
    visible=active.map(item=>handles.get(item.id));
   }
   await visibleFrame(visible);const latencyMs=performance.now()-t;transitions.push({zone:event.zone,readyWallMs:latencyMs,coldAtArrival:bounded?null:coldAtArrival,fromStartMs:performance.now()-start});sample();
   document.querySelector('#status').textContent=`${manifest.size} instances / ${manifest.pattern} / ${mode} / zone ${event.zone}`;
   if(mode==='predictive'&&event.hint!==null){const ids=manifest.instances.filter(item=>item.zone===event.hint).map(item=>item.assetId);const prefetch=loadAll(ids);prefetches.push(prefetch);}
   if(index<events.length-1)await sleep(event.dwellMs);
  }
  await Promise.all(prefetches);await tick();sample();recording=false;
  const result={size:manifest.size,pattern:manifest.pattern,mode,latency,warm,initialReadyMs:transitions[0].fromStartMs,transitionP95Ms:quantile(transitions.slice(1).map(item=>item.readyWallMs),.95),elapsedMs:performance.now()-start,transitions,totals,stages,
   frameMs:{p50:quantile(frames,.5),p95:quantile(frames,.95),p99:quantile(frames,.99),samples:frames.length},gpuWholeFrameMs:{p50:quantile(gpu,.5),p95:quantile(gpu,.95),samples:gpu.length},gpuUploadOnlyMs:null,gpuUploadNote:'Public adapter does not expose upload-only GPU timing; template timing is CPU meshing/buffer submission. Driver frame queries are not upload measurements.',
   longTasks,longTaskCount:longTasks.length,observedPeakHeapBytes:peakHeap||null,estimatedPeakGeometryBufferBytes:peakGeometry,observedPeakMeshes:peakMeshes,cacheEntries:bounded?.stats().entries??cache.size,activeInstances:bounded?.stats().activeInstances??handles.size,residencySamples,geometryNote:'Geometry estimate uses 10 float components/vertex and 32-bit indices; excludes driver allocations/materials. Heap is sampled, not exhaustive peak.'};
  if(config.capture)result.snapshotPng=document.querySelector('canvas').toDataURL('image/png');window.__streamingResult=result;return result;
 }finally{recording=false;await Promise.allSettled(prefetches);bounded?.close();for(const handle of handles.values())handle.dispose();for(const template of cache.values())template.dispose();window.__streamingReleased={meshes:scene.meshes.length,nodes:scene.transformNodes.length,materials:scene.materials.length};}
};
window.__streamingEnvironment=()=>({renderer:engine.getGlInfo(),timerQuery:Boolean(engine.getCaps().timerQuery)});window.__streamingReady=true;window.addEventListener('pagehide',()=>{observer?.disconnect();instrumentation.dispose();scene.dispose();engine.dispose();});
