import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { createCharacterLab } from './character-lab.js';
import './studio.css';
const canvas=document.querySelector<HTMLCanvasElement>('#canvas')!;
const engine=new Engine(canvas,true,{preserveDrawingBuffer:true,stencil:true});
const scene=new Scene(engine);scene.clearColor=new Color4(.08,.08,.14,1);
const camera=new ArcRotateCamera('camera',Math.PI/4,1.1,5,Vector3.Zero(),scene);
camera.attachControl(canvas,true);
const status=document.querySelector<HTMLElement>('#status')!;
let lab:ReturnType<typeof createCharacterLab>|undefined;
function mount(){lab=createCharacterLab(scene,camera,(tri,vox,label)=>{status.textContent=`${label} · ${vox} voxels · ${tri} triangles`;},document.querySelector<HTMLElement>('#content')!);}
mount();
const resize=()=>engine.resize();window.addEventListener('resize',resize);
engine.runRenderLoop(()=>scene.render());
let disposed=false;
function dispose(){if(disposed)return;disposed=true;lab?.dispose();engine.stopRenderLoop();window.removeEventListener('resize',resize);scene.dispose();engine.dispose();}
Object.assign(window,{
  __voxkeraDiagnostics:()=>({frames:scene.getFrameId(),ready:scene.isReady(),meshes:scene.meshes.length,nodes:scene.transformNodes.length,materials:scene.materials.length,geometries:scene.geometries.length,activeMeshes:scene.getActiveMeshes().length}),
  __voxkeraRemount:()=>{lab?.dispose();mount();},
  __voxkeraDispose:dispose,
});
window.addEventListener('pagehide',dispose,{once:true});
if (new URLSearchParams(location.search).get('studio-test') === '1') {
  Object.assign(window, { __voxkeraStudio: () => lab?.diagnostics?.() });
}
