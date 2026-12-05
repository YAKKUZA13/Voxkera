import { createHash } from 'node:crypto';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { baselineRecipe } from './compare.mjs';
import { voxelizeSweep } from './tapered-sweep.mjs';
const canonical = value => JSON.stringify(value && typeof value==='object' ? Array.isArray(value) ? value.map(item=>JSON.parse(canonical(item))) : Object.fromEntries(Object.keys(value).filter(key=>value[key]!==undefined).sort().map(key=>[key,JSON.parse(canonical(value[key]))])) : value);
const hash = text => createHash('sha256').update(text).digest('hex');
/** Experimental source conversion; caller must retain the loss report and authoring source. */
export function lowerSweepToV1(source,{id='lowered-sweep',maxShapes=64}={}) {
  const target=voxelizeSweep(source);if(!target.ok)return target;
  if(!Number.isInteger(maxShapes)||maxShapes<source.knots.length||maxShapes>64)return{ok:false,errors:[{path:'/maxShapes',code:'LoweringBudget',message:'Keep each original knot and use at most 64 ellipsoids'}]};
  const recipe=baselineRecipe({id,knots:source.knots},maxShapes),compiled=compileCharacterAsset(recipe);if(!compiled.ok)return compiled;
  const expected=new Set(target.cells.map(cell=>cell.join(','))),actual=new Set(compiled.asset.character.root.voxels.map(({x,y,z})=>`${x},${y},${z}`));
  const missing=[...expected].filter(cell=>!actual.has(cell)).length,extra=[...actual].filter(cell=>!expected.has(cell)).length;
  const text=JSON.stringify(recipe,null,2)+'\n';
  return{ok:true,recipe,text,report:{reportVersion:1,sourceDialect:'private-tapered-sweep-v1',targetDialect:'character-v1',canonicalPrototypeSha256:hash(canonical(source)),recipeBytesSha256:hash(text),
    occupiedCellDelta:{expected:expected.size,actual:actual.size,missing,extra},geometry:missing||extra?'approximate':'voxel-exact-at-current-grid',
    losses:['Sweep knot/radius controls become independent ellipsoid shapes; retain the original source.',...(missing||extra?['Occupied voxels differ at the declared integer-center grid.']:[])],
    requiresLossAcknowledgement:true,publicCompilerValidated:true,shapeCount:maxShapes}};
}
