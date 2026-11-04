import {Color3,Color4} from '@babylonjs/core/Maths/math.color.js';
import {Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {MultiMaterial} from '@babylonjs/core/Materials/multiMaterial.js';
import {StandardMaterial} from '@babylonjs/core/Materials/standardMaterial.js';
import {MeshBuilder} from '@babylonjs/core/Meshes/meshBuilder.js';
import {TransformNode} from '@babylonjs/core/Meshes/transformNode.js';
import type {Scene} from '@babylonjs/core/scene.js';
import type {ArcRotateCamera} from '@babylonjs/core/Cameras/arcRotateCamera.js';
import {loadCharacterRecipe} from '@voxkera/engine-recipe';
import {compileCharacterAsset} from '@voxkera/voxel-core';
import {collectRigMeshes,createCharacterAssetRig,createVoxelStage} from '@voxkera/voxel-babylon';

export const REVIEW_VIEWS={front:[Math.PI/2,Math.PI/2],side:[0,Math.PI/2],back:[-Math.PI/2,Math.PI/2],'three-quarter':[Math.PI/4,1.1],game:[Math.PI/4,.65]} as const;
export type ReviewPose={clip:string|null;time:number};
export type ReviewPass='neutral'|'silhouette'|'albedo';

/** Opt-in capture route. Source is always validated; no filesystem/URL/eval input. */
export function createCaptureReview(scene:Scene,camera:ArcRotateCamera){
 const stage=createVoxelStage(scene,camera,{pixelHeight:0,viewHeight:2,keyIntensity:.6,fillIntensity:1});
 stage.key.direction.set(-.6,-1,-.8);stage.key.position.set(6,10,8);stage.key.diffuse=Color3.White();stage.fill.diffuse=Color3.White();stage.fill.groundColor.set(.8,.8,.8);
 let rig:ReturnType<typeof createCharacterAssetRig>|undefined,asset:Extract<ReturnType<typeof compileCharacterAsset>,{ok:true}>['asset']|undefined;
 let meshes:ReturnType<typeof collectRigMeshes>=[],originals=new Map<ReturnType<typeof collectRigMeshes>[number],{material:ReturnType<typeof collectRigMeshes>[number]['material'];vertex:boolean}>();
 let albedo:MultiMaterial|undefined,silhouette:StandardMaterial|undefined,markerMaterial:StandardMaterial|undefined;
 let markers:{socket:string;anchor:TransformNode}[]=[],sourceHash='',disposed=false,currentPass:ReviewPass='neutral';
 let framing:{min:number[];max:number[];maxPoseDiagonal:number}|undefined,loadVersion=0;
 function alive(){if(disposed)throw new Error('Review host is disposed');}
 function clear(){
  for(const mesh of meshes){const original=originals.get(mesh)!;mesh.material=original.material;mesh.useVertexColors=original.vertex;}
  rig?.dispose();rig=undefined;meshes=[];originals.clear();markers=[];
  albedo?.subMaterials.forEach(material=>material?.dispose());albedo?.dispose(false,false,false);silhouette?.dispose();markerMaterial?.dispose();
  albedo=undefined;silhouette=undefined;markerMaterial=undefined;asset=undefined;sourceHash='';framing=undefined;
 }
 function pose(value:ReviewPose,attachments=false){
  alive();if(!rig||!asset)throw new Error('Load a validated source first');
  if(!value||Object.keys(value).sort().join(',')!=='clip,time'||!Number.isFinite(value.time)||value.time<0)throw new Error('Invalid review pose');
  if(value.clip===null){if(value.time!==0)throw new Error('Rest pose requires time 0');rig.stop();}
  else{const clip=asset.recipe.clips.find(clip=>clip.id===value.clip);if(!clip||value.time>clip.duration)throw new Error('Unknown clip or time outside duration');rig.sampleClip(clip.id,value.time);}
  for(const marker of markers)marker.anchor.setEnabled(attachments);
  for(const node of [rig.root,...rig.root.getDescendants()])if(node instanceof TransformNode){const matrix=node.computeWorldMatrix(true);if(!matrix.asArray().every(Number.isFinite))throw new Error('Nonfinite rig transform');}
 }
 function bounds(){
  const min=new Vector3(Infinity,Infinity,Infinity),max=new Vector3(-Infinity,-Infinity,-Infinity);
  for(const mesh of rig!.root.getChildMeshes(false))if(mesh.isEnabled()&&mesh.isVisible){mesh.computeWorldMatrix(true);const box=mesh.getBoundingInfo().boundingBox;min.minimizeInPlace(box.minimumWorld);max.maximizeInPlace(box.maximumWorld);}
  if(![...min.asArray(),...max.asArray()].every(Number.isFinite))throw new Error('Empty review bounds');return{min,max};
 }
 function frame(poses:ReviewPose[],attachments=false){
  alive();if(!Array.isArray(poses)||!poses.length||poses.length>161)throw new Error('Expected 1..161 framing poses');
  const min=new Vector3(Infinity,Infinity,Infinity),max=new Vector3(-Infinity,-Infinity,-Infinity);let maxPoseDiagonal=0;
  for(const item of poses){pose(item,attachments);const b=bounds();min.minimizeInPlace(b.min);max.maximizeInPlace(b.max);maxPoseDiagonal=Math.max(maxPoseDiagonal,b.max.subtract(b.min).length());}
  framing={min:min.asArray(),max:max.asArray(),maxPoseDiagonal};
  camera.radius=Math.max(5,maxPoseDiagonal*2);camera.minZ=.01;camera.maxZ=Math.max(100,camera.radius*4);
  stage.setViewHeight(Math.max(.01,maxPoseDiagonal*1.2));return framing;
 }
 function pass(value:ReviewPass){
  if(!['neutral','silhouette','albedo'].includes(value))throw new Error('Unsupported review pass');
  currentPass=value;
  for(const mesh of meshes){const original=originals.get(mesh)!;mesh.material=value==='neutral'?original.material:value==='albedo'?albedo!:silhouette!;mesh.useVertexColors=value==='neutral'?original.vertex:false;mesh.receiveShadows=value==='neutral';}
  scene.clearColor=value==='silhouette'?new Color4(1,1,1,1):new Color4(.18,.20,.23,1);
 }
 return{
  async load(text:string){
   alive();if(typeof text!=='string'||text.length>1000000||new TextEncoder().encode(text).length>1000000)throw new Error('Source byte limit exceeded');
   const loaded=loadCharacterRecipe(text);if(!loaded.ok)throw new Error(JSON.stringify(loaded.errors));const built=compileCharacterAsset(loaded.recipe);if(!built.ok)throw new Error(JSON.stringify(built.errors));
   const version=++loadVersion,digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));alive();if(version!==loadVersion)throw new Error('Review source was superseded');clear();
   try{
    asset=built.asset;rig=createCharacterAssetRig(scene,asset);meshes=collectRigMeshes(rig.root);
    for(const mesh of meshes){stage.addMesh(mesh);originals.set(mesh,{material:mesh.material,vertex:mesh.useVertexColors});}
    albedo=new MultiMaterial('review:albedo',scene);
    albedo.subMaterials=asset.recipe.palette.map(entry=>{const material=new StandardMaterial('review:color:'+entry.id,scene);material.disableLighting=true;material.diffuseColor=Color3.Black();material.specularColor=Color3.Black();material.emissiveColor=Color3.FromArray(entry.color);return material;});
    silhouette=new StandardMaterial('review:silhouette',scene);silhouette.disableLighting=true;silhouette.diffuseColor=Color3.Black();silhouette.emissiveColor=Color3.Black();
    markerMaterial=new StandardMaterial('review:socket-marker',scene);markerMaterial.disableLighting=true;markerMaterial.emissiveColor.set(1,0,1);
    let minY=Infinity,maxY=-Infinity;const measure=(part:typeof built.asset.character.root)=>{for(const voxel of part.voxels){minY=Math.min(minY,voxel.y-.5);maxY=Math.max(maxY,voxel.y+.5);}part.children.forEach(measure);};measure(asset.character.root);
    for(const definition of asset.recipe.sockets){
     const anchor=new TransformNode('review:anchor:'+definition.id,scene);rig.attach(definition.id,anchor);
     const marker=MeshBuilder.CreateBox('review:dummy:'+definition.id,{size:(maxY-minY)*.06},scene);marker.parent=anchor;marker.material=markerMaterial;
     markers.push({socket:definition.id,anchor});anchor.setEnabled(false);
    }
    sourceHash=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');pose({clip:null,time:0});frame([{clip:null,time:0}]);pass('neutral');
    return{sourceHash,metrics:asset.metrics,sockets:asset.recipe.sockets.map(socket=>socket.id)};
   }catch(error){clear();throw error;}
  },
  frame,
  shot(config:{pose:ReviewPose;pass:ReviewPass;view:keyof typeof REVIEW_VIEWS;attachments:boolean}){
   alive();if(!Object.hasOwn(REVIEW_VIEWS,config.view))throw new Error('Unsupported review view');pose(config.pose,config.attachments);pass(config.pass);
   [camera.alpha,camera.beta]=REVIEW_VIEWS[config.view];
   const currentBounds=bounds();camera.target.copyFrom(currentBounds.min.add(currentBounds.max).scale(.5));
   const alignments=markers.filter(marker=>marker.anchor.isEnabled()).map(marker=>{const socket=rig!.sockets.get(marker.socket)!;socket.computeWorldMatrix(true);marker.anchor.computeWorldMatrix(true);return{socket:marker.socket,error:Vector3.Distance(socket.getAbsolutePosition(),marker.anchor.getAbsolutePosition())};});
   return{sourceHash,pass:currentPass,framing,bounds:{min:currentBounds.min.asArray(),max:currentBounds.max.asArray()},pose:config.pose,view:config.view,finiteTransforms:true,attachments:alignments,camera:{alpha:camera.alpha,beta:camera.beta,radius:camera.radius,target:camera.target.asArray(),ortho:[camera.orthoLeft,camera.orthoRight,camera.orthoBottom,camera.orthoTop]}};
  },
  stats(){return{sourceHash,meshes:scene.meshes.length,nodes:scene.transformNodes.length,materials:scene.materials.length};},
  dispose(){if(disposed)return;clear();stage.dispose();disposed=true;},
 };
}
