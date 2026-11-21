import {loadCharacterRecipe, type CharacterRecipeV1} from '@voxkera/engine-recipe';
import {compileCharacterAsset, CharacterAnimator, createIndexedPalette, blendCharacterPoses, type RGB} from '@voxkera/voxel-core';
import {createCharacterAssetTemplate, createVoxelMeshTemplate, type CharacterTemplate, type CharacterInstance, type VoxelMeshTemplate} from '@voxkera/voxel-babylon';
import {findNavigationPath, sweepCircleAabb, SpatialHashXZ, DynamicNavigationGrid, type GridData, type SweepContactXZ} from '@voxkera/engine-terrain';
import {validateSceneKit, type SceneKitSpec} from '@voxkera/engine-scene';
import {buildSceneKit, type SceneKitHandle} from '@voxkera/scene-babylon';
import type {Scene} from '@babylonjs/core/scene.js';
const grid:GridData={cols:3,rows:3,cellSize:1};
const path=findNavigationPath(grid,{col:0,row:0},{col:2,row:2},()=>false);void path;
const color:RGB=[.2,.3,.4];createIndexedPalette([{label:'base',base:color}],color);
declare const scene:Scene, kit:SceneKitSpec, recipe:CharacterRecipeV1;
const validation=validateSceneKit(kit);const handle:SceneKitHandle=buildSceneKit(scene,kit);void handle;void validation;
const parsed=loadCharacterRecipe('{}');void parsed;
const compiled=compileCharacterAsset(recipe);
if(compiled.ok) {const template=createCharacterAssetTemplate(scene,compiled.asset);const instance=template.instantiate();instance.play('look');instance.dispose();template.dispose();}
if(compiled.ok) {
  const family:CharacterTemplate=createCharacterAssetTemplate(scene,compiled.asset,{origin:'ground',targetHeight:1.85});
  const actor:CharacterInstance=family.instantiate({materials:{all:{tint:[1,.5,.5]}}});
  actor.applyPose(blendCharacterPoses([],[],{weight:.5,mask:[]}));
  const height:number=actor.metadata.size[1];void height;
  actor.clearMaterialOverrides();actor.dispose();family.dispose();
}
const prop:VoxelMeshTemplate=createVoxelMeshTemplate(scene,[],{name:'empty',normalize:false});
const copy=prop.instantiate({position:[1,0,2],scale:.25});prop.dispose();copy.dispose();
const contact:SweepContactXZ|null=sweepCircleAabb({x:0,z:0},{x:1,z:0},.1,{minX:2,maxX:3,minZ:0,maxZ:1});void contact;
const broadphase=new SpatialHashXZ<{id:string;x:number;z:number;radius:number}>();broadphase.insert({id:'a',x:0,z:0,radius:.5});broadphase.query(0,0,1);
const occupancy=new DynamicNavigationGrid(2,2);occupancy.setBlockedCells('a',[0]);occupancy.removeOwner('a');
void CharacterAnimator;
