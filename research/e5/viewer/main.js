import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { buildVoxelMeshGreedy, createVoxelStage } from '@voxkera/voxel-babylon';
async function main(){
const data=await(await fetch('/comparison-data.json')).json();
const contexts=['baseline','prototype'].map(id=>{const engine=new Engine(document.getElementById(id),true,{preserveDrawingBuffer:true}),scene=new Scene(engine),camera=new ArcRotateCamera(id,Math.PI/2,Math.PI/2,100,Vector3.Zero(),scene);
  const stage=createVoxelStage(scene,camera,{viewHeight:40,pixelHeight:0,keyIntensity:.6,fillIntensity:1});stage.key.direction.set(-.6,-1,-.8);stage.key.position.set(6,10,8);stage.key.diffuse.set(1,1,1);stage.fill.diffuse.set(1,1,1);stage.fill.groundColor.set(.8,.8,.8);scene.clearColor=new Color4(.18,.2,.23,1);
  engine.runRenderLoop(()=>scene.render());return{id,engine,scene,camera,stage,mesh:undefined};});
let revision=0;
function update(){const probe=data.find(probe=>probe.id===document.getElementById('probe').value),view=document.getElementById('view').value;
  const min=[0,1,2].map(axis=>Math.min(...probe.prototype.map(cell=>cell[axis]))-.5),max=[0,1,2].map(axis=>Math.max(...probe.prototype.map(cell=>cell[axis]))+.5),diameter=Math.hypot(...max.map((p,i)=>p-min[i]));
  for(const c of contexts){c.mesh?.dispose(false,true);const voxels=probe[c.id].map(([x,y,z])=>({x,y,z,sx:1,sy:1,sz:1,color:[.75,.59,.3],material:0}));
    c.mesh=buildVoxelMeshGreedy(c.scene,voxels,{name:c.id,normalize:false,flat:true,matte:true});c.stage.addMesh(c.mesh);c.camera.target.set(...min.map((p,i)=>(p+max[i])/2));c.camera.alpha=view==='front'?Math.PI/2:Math.PI/4;c.camera.beta=view==='front'?Math.PI/2:1.1;
    c.stage.setViewHeight(diameter*1.15/Math.min(1,c.engine.getRenderWidth()/c.engine.getRenderHeight()));}
  document.getElementById('reference').src=`/reference/${probe.id}.svg`;document.getElementById('title').textContent=`E5 geometry experiment / ${probe.id} / ${view}`;document.getElementById('status').textContent=`  ${probe.baseline.length} vs ${probe.prototype.length} occupied cells`;document.body.dataset.revision=String(++revision);
}
document.getElementById('probe').replaceChildren(...data.map(probe=>new Option(probe.id,probe.id)));document.getElementById('probe').onchange=update;document.getElementById('view').onchange=update;
window.__geometryReview=()=>({ready:contexts.every(c=>c.scene.isReady()),frames:contexts.map(c=>c.scene.getFrameId()),resources:contexts.map(c=>({meshes:c.scene.meshes.length,materials:c.scene.materials.length,geometries:c.scene.geometries.length}))});
window.addEventListener('resize',()=>contexts.forEach(c=>c.engine.resize()));window.addEventListener('pagehide',()=>contexts.forEach(c=>{c.stage.dispose();c.scene.dispose();c.engine.dispose();}));update();
}
main().catch(error=>{console.error(error);document.body.dataset.error=String(error);});
