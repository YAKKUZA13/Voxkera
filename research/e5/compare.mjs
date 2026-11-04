import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { CHARACTER_LIMITS, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { geometryProbes } from '../../scripts/ai-native/geometry-probes.mjs';
import { voxelizeSweep } from './tapered-sweep.mjs';
export const output = fileURLToPath(new URL('../../artifacts/ai-native/e5-02/', import.meta.url));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const median = values => values.slice().sort((a,b)=>a-b)[Math.floor(values.length/2)];
/** Preserve all original knots, repeatedly subdivide the longest current segment. */
export function baselineRecipe(probe, count) {
  const points = structuredClone(probe.knots);
  while (points.length < count) {
    let index = 0, longest = -1;
    for (let i=0;i<points.length-1;i++) { const length = Math.hypot(...points[i].slice(0,3).map((p,axis)=>p-points[i+1][axis])); if(length>longest){index=i;longest=length;} }
    points.splice(index+1,0,points[index].map((value,axis)=>(value+points[index+1][axis])/2));
  }
  return { formatVersion:1,kind:'character',id:`probe-${probe.id}`,palette:[{id:'gold',color:[.75,.59,.3]}],
    parts:[{id:'root',pivot:[0,0,0],shapes:points.map(point=>({kind:'ellipsoid',center:point.slice(0,3),radii:[point[3],point[3],point[3]],color:'gold'}))}],
    sockets:[],clips:[],budget:{maxVoxels:CHARACTER_LIMITS.voxels,maxCandidateCells:CHARACTER_LIMITS.candidateCells,maxMeshingCells:CHARACTER_LIMITS.meshingCells},
    quality:{criticalFeatures:['source silhouette'],requiredViews:['front','side','back','three-quarter']} };
}
export function compareGeometry() {
  fs.mkdirSync(output,{recursive:true}); const cases=[],render=[];
  for(const probe of geometryProbes.probes.filter(probe=>probe.candidate==='tapered-sweep')) {
    const source={prototypeVersion:1,kind:'tapered-sweep',knots:probe.knots}, prototype=voxelizeSweep(source); assert.ok(prototype.ok,JSON.stringify(prototype));
    assert.equal(hash(voxelizeSweep(source).cells),hash(prototype.cells));
    const target=new Set(prototype.cells.map(cell=>cell.join(','))), timings=[];
    for(let warm=0;warm<3;warm++)voxelizeSweep(source);
    for(let repeat=0;repeat<15;repeat++){const start=performance.now();voxelizeSweep(source);timings.push(performance.now()-start);}
    const baselines=[];
    for(const count of [...new Set([probe.knots.length,16,32,64])]) {
      const recipe=baselineRecipe(probe,count), loaded=loadCharacterRecipe(JSON.stringify(recipe)); assert.ok(loaded.ok,JSON.stringify(loaded));
      const result=compileCharacterAsset(recipe);assert.ok(result.ok,JSON.stringify(result));
      const cells=result.asset.character.root.voxels.map(({x,y,z})=>[x,y,z]), set=new Set(cells.map(cell=>cell.join(',')));
      const intersection=[...set].filter(cell=>target.has(cell)).length, union=set.size+target.size-intersection;
      const ms=[]; for(let warm=0;warm<3;warm++)compileCharacterAsset(recipe);
      for(let repeat=0;repeat<15;repeat++){const start=performance.now();compileCharacterAsset(recipe);ms.push(performance.now()-start);}
      baselines.push({shapes:count,shapeBytes:bytes(recipe.parts[0].shapes),fullRecipeBytes:bytes(recipe),occupiedCells:set.size,intersection,union,iou:intersection/union,metrics:result.asset.metrics,validateAndVoxelizeMedianMs:median(ms),rawMs:ms});
      if(count===64) {render.push({id:probe.id,baseline:cells,prototype:prototype.cells}); fs.writeFileSync(path.join(output,`${probe.id}.v1.json`),JSON.stringify(recipe,null,2)+'\n');}
    }
    cases.push({id:probe.id,prototype:{sourceBytes:bytes(source),controlKnots:source.knots.length,work:prototype.work,cellHash:hash(prototype.cells),validateAndVoxelizeMedianMs:median(timings),rawMs:timings},baselines});
  }
  const report={ok:true,kind:'private synthetic geometry experiment',prototype:'piecewise-linear union of varying-radius balls; spherical caps; integer centers; inclusive 1e-10 boundary',node:process.version,
    samplesPerTiming:15,warmups:3,sourceBytesNote:'Prototype geometry object vs v1 shapes array; full v1 envelope bytes also recorded.',oracleNote:'IoU is relative to the stated analytic probe contract, not human likeness or an independent image reconstruction score.',
    fidelity:'human/not evaluated',editorAdjustmentTime:'not measured',cases};
  fs.writeFileSync(path.join(output,'comparison.json'),JSON.stringify(report,null,2)+'\n');
  fs.writeFileSync(path.join(output,'render-data.json'),JSON.stringify(render)+'\n');
  return {report,render};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {const {report}=compareGeometry();console.log(JSON.stringify(report.cases.map(item=>({id:item.id,bytes:item.prototype.sourceBytes,baseline64Bytes:item.baselines.at(-1).shapeBytes,iou:item.baselines.at(-1).iou,prototypeMs:item.prototype.validateAndVoxelizeMedianMs,baseline64Ms:item.baselines.at(-1).validateAndVoxelizeMedianMs})),null,2));}
