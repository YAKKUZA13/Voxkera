import {loadCharacterRecipe, createCharacterAuthoringPrompt, type CharacterRecipeV1} from '@voxkera/engine-recipe';
import {compileCharacterAsset, CharacterAnimator, blendCharacterPoses, type CharacterPartPose, type RGB, createIndexedPalette} from '@voxkera/voxel-core';
import {findNavigationPath, sweepCircleCircle, SpatialHashXZ, DynamicNavigationGrid, type SweepContactXZ, type GridData} from '@voxkera/engine-terrain';
import {validateSceneKit, type SceneKitSpec} from '@voxkera/engine-scene';
declare const recipe:CharacterRecipeV1, kit:SceneKitSpec;
const grid:GridData={cols:3,rows:3,cellSize:1};
findNavigationPath(grid,{col:0,row:0},{col:2,row:2},()=>false);
const color:RGB=[1,0,0];createIndexedPalette([{label:'red',base:color}],color);
const parsed=loadCharacterRecipe('{}');void parsed;
const chatPrompt:string=createCharacterAuthoringPrompt('A copper owl');void chatPrompt;
const result=compileCharacterAsset(recipe);if(result.ok){const name:string=result.asset.character.name;void name;}
validateSceneKit(kit);void CharacterAnimator;
const poses:CharacterPartPose[]=blendCharacterPoses([],[],{mask:[],weight:.5});void poses;
const contact:SweepContactXZ|null=sweepCircleCircle({x:0,z:0},{x:10,z:0},.2,{x:5,z:0,radius:1});void contact;
new SpatialHashXZ().query(0,0,1);new DynamicNavigationGrid(2,2).setBlockedCells('a',[1]);
