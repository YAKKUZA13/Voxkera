import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { createCharacterLab } from './character-lab.js';
import { createCaptureReview } from './capture-review.js';
document.title = 'Voxkera Studio | Character workspace';
document.body.replaceChildren(document.querySelector<HTMLTemplateElement>('#character-workspace')!.content);
const canvas=document.querySelector<HTMLCanvasElement>('#canvas')!;
const engine=new Engine(canvas,true,{preserveDrawingBuffer:true,stencil:true});
const scene=new Scene(engine);scene.clearColor=new Color4(.08,.08,.14,1);
const camera=new ArcRotateCamera('camera',Math.PI/4,1.1,5,Vector3.Zero(),scene);
camera.attachControl(canvas,true);
const status=document.querySelector<HTMLElement>('#status')!;
let lab:ReturnType<typeof createCharacterLab>|undefined;
const query=new URLSearchParams(location.search);
const captureReview=query.get('capture-review')==='1';
const modelBatch=query.get('model-benchmark')==='batch';
const instanceBenchmark=query.get('instance-benchmark')==='1';
function mount(){
 if(captureReview){document.body.dataset.captureReview='1';const host=createCaptureReview(scene,camera);lab=host;engine.resize();Object.assign(window,{__voxkeraReview:host});}
 else lab=createCharacterLab(scene,camera,(tri,vox,label)=>{status.textContent=`${label} · ${vox} voxels · ${tri} triangles`;},document.querySelector<HTMLElement>('#content')!);
}
if(instanceBenchmark) {
  void import('./instance-benchmark.js').then(({createInstanceBenchmark})=>{
    if(!scene.isDisposed) Object.assign(window,{__voxkeraInstances:createInstanceBenchmark(scene,camera)});
  });
} else if(modelBatch) {
  void import('./model-benchmark.js').then(async ({createModelBenchmark})=>{
    const diagnosticsMode=query.get('model-diagnostics');
    if(diagnosticsMode==='read'||diagnosticsMode==='1') {
      const {mountModelDiagnostics}=await import('./model-diagnostics-host.js');
      if(scene.isDisposed) return;
      document.body.dataset.modelDiagnostics=diagnosticsMode;
      const diagnostics=mountModelDiagnostics(document.querySelector<HTMLElement>('#content')!,diagnosticsMode==='1',query.get('webmcp')==='1',
        observe=>createModelBenchmark(scene,camera,observe));
      scene.onDisposeObservable.addOnce(diagnostics.dispose);
      Object.assign(window,{__voxkeraModelBatch:diagnostics.benchmark,__voxkeraModelDiagnostics:diagnostics.tools});
    } else if(!scene.isDisposed) Object.assign(window,{__voxkeraModelBatch:createModelBenchmark(scene,camera)});
  });
} else mount();
const resize=()=>engine.resize();window.addEventListener('resize',resize);
engine.runRenderLoop(()=>scene.render());
let disposed=false;
function dispose(){if(disposed)return;disposed=true;lab?.dispose();engine.stopRenderLoop();window.removeEventListener('resize',resize);scene.dispose();engine.dispose();}
Object.assign(window,{
  __voxkeraDiagnostics:()=>({frames:scene.getFrameId(),ready:scene.isReady(),meshes:scene.meshes.length,nodes:scene.transformNodes.length,materials:scene.materials.length,geometries:scene.geometries.length,activeMeshes:scene.getActiveMeshes().length}),
  __voxkeraRemount:()=>{lab?.dispose();mount();},
  __voxkeraDispose:dispose,
});
window.addEventListener('pagehide',event=>{if(!event.persisted)dispose();});
if (query.get('studio-test') === '1') {
  Object.assign(window, { __voxkeraStudio: () => lab?.diagnostics?.() });
}
if (query.get('model-benchmark') === 'import') {
  Object.assign(window, { __voxkeraModelFingerprint: () => lab?.modelFingerprint?.() });
}
