import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { characterRecipeJsonSchema } from '@voxkera/engine-recipe';
import { root,walk } from '../../scripts/lib.mjs';
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sources=['examples/character/public/characters/warden.json','examples/character/public/characters/lantern-beetle.json','examples/character/public/characters/rune-sword.json','examples/character/public/characters/copper-owl.json','skills/voxkera-assets/assets/moss-courier.json','skills/voxkera-assets/assets/reef-ray.json','skills/voxkera-assets/assets/signal-lantern.json','skills/voxkera-assets/assets/black-gold-knight.json'];
export const sourceIdentity=hash(sources.map(file=>file+':'+hash(fs.readFileSync(path.join(root,file)))).join('\n'));
export const compilerIdentity={version:JSON.parse(fs.readFileSync(path.join(root,'packages/voxel-core/package.json'))).version,schemaSha256:hash(JSON.stringify(characterRecipeJsonSchema())),artifactSha256:hash(['engine-recipe','voxel-core','voxel-babylon'].flatMap(name=>walk(path.join(root,'packages',name,'dist')).filter(file=>file.endsWith('.js')).map(file=>path.relative(root,file)+':'+hash(fs.readFileSync(file)))).join('\n'))};
export function buildBenchmarkManifest(size,pattern='shared') {
 if(![50,500,5000].includes(size)||!['shared','varied','unique'].includes(pattern))throw new Error('Use 50/500/5000 and shared/varied/unique');
 const zoneCount=Math.ceil(size/25),assetCount=pattern==='unique'?size:Math.min(zoneCount,pattern==='shared'?8:50),assets=[],bodies=new Map();
 for(let index=0;index<assetCount;index++){const recipe=pattern==='unique'?{formatVersion:1,kind:'character',id:`unique-${index}`,palette:[{id:'color',color:[(index+1)/5001,((index*17)%5001)/5001,.4]}],parts:[{id:'root',pivot:[0,0,0],shapes:[{kind:'box',min:[0,0,0],max:[1+index%3,2+Math.floor(index/3)%3,1+index%2],color:'color'}]}],sockets:[],clips:[],budget:{maxVoxels:1000,maxCandidateCells:1000,maxMeshingCells:1000},quality:{criticalFeatures:['owned marker control'],requiredViews:['front']}}:JSON.parse(fs.readFileSync(path.join(root,sources[index%sources.length]),'utf8'));
  if(pattern==='varied'){recipe.id=`variation-${index}`;recipe.palette[0].color=recipe.palette[0].color.map((c,axis)=>Math.max(0,Math.min(1,c+((index+axis)%7-3)*.012)));}
  const body=JSON.stringify(recipe),sha256=hash(body),id=`asset-${index}`;bodies.set(sha256,body);assets.push({id,sha256,bytes:Buffer.byteLength(body),path:`./assets/${sha256}.json`});
 }
 const instances=Array.from({length:size},(_,index)=>{const zone=Math.floor(index/25),slot=index%25;return{id:`instance-${index}`,assetId:assets[pattern==='unique'?index:zone%assetCount].id,zone,position:[zone*16+(slot%5)*1.3,0,Math.floor(slot/5)*1.3]};});
 return{manifest:{manifestVersion:1,kind:'streaming-benchmark',compilerIdentity,size,pattern,assets,instances},bodies};
}
export function cameraEvents(manifest,route='walk',dwellMs=150){const last=Math.ceil(manifest.size/25)-1;const zones=route==='walk'?[0,1,2,3]:route==='sprint'?[0,3,6,9]:route==='teleport'?[0,last]:route==='oscillate'?[0,1,0,1]:null;if(!zones)throw new Error('Unknown route');
 return zones.map(zone=>Math.min(last,zone)).filter((zone,i,array)=>i===0||zone!==array[i-1]).map((zone,index,array)=>({zone,dwellMs,hint:route==='teleport'||index===array.length-1?null:array[index+1]}));}
