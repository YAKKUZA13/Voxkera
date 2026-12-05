import assert from 'node:assert/strict';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { geometryProbes } from '../scripts/ai-native/geometry-probes.mjs';
import { lowerSweepToV1 } from '../research/e5/lower-to-v1.mjs';
for(const probe of geometryProbes.probes.filter((p:{candidate:string})=>p.candidate==='tapered-sweep')) {
 const source={prototypeVersion:1,kind:'tapered-sweep',knots:probe.knots};const result=lowerSweepToV1(source);assert.ok(result.ok,JSON.stringify(result));
 assert.ok(loadCharacterRecipe(result.text).ok);assert.ok(result.report.requiresLossAcknowledgement);assert.ok(result.report.losses.length>0);assert.equal(result.report.shapeCount,64);
 assert.deepEqual(lowerSweepToV1(source),result);assert.equal(result.report.canonicalPrototypeSha256,lowerSweepToV1({knots:probe.knots,kind:'tapered-sweep',prototypeVersion:1}).report.canonicalPrototypeSha256);
 assert.equal(result.report.canonicalPrototypeSha256,lowerSweepToV1({...source,budget:undefined}).report.canonicalPrototypeSha256);
 assert.ok(!lowerSweepToV1(source,{maxShapes:65}).ok);assert.ok(!lowerSweepToV1(source,{maxShapes:1}).ok);
 if(probe.id==='handle')assert.ok(result.report.occupiedCellDelta.missing>0);
}
assert.ok(!lowerSweepToV1({prototypeVersion:1,kind:'javascript',knots:[]}).ok);
console.log('PASS experimental sweep lowering: valid strict v1 output, deterministic hashes, explicit geometry/editability losses and bounded expansion');
