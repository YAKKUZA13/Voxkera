import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { root } from '../lib.mjs';
const cases=JSON.parse(fs.readFileSync(path.join(root,'tests/ai-native/cases.json'),'utf8')),results=[];
for(const item of cases){const bytes=fs.readFileSync(path.join(root,item.recipe)),loaded=loadCharacterRecipe(bytes.toString('utf8'));assert.ok(loaded.ok,JSON.stringify(loaded));
 const before=JSON.stringify(loaded.recipe),samples=[];let compiled;
 for(let warmup=0;warmup<3;warmup++)assert.ok(compileCharacterAsset(loaded.recipe).ok);
 for(let repeat=0;repeat<15;repeat++){const start=performance.now();compiled=compileCharacterAsset(loaded.recipe);samples.push(performance.now()-start);assert.ok(compiled.ok);}
 assert.equal(JSON.stringify(loaded.recipe),before);const sorted=samples.slice().sort((a,b)=>a-b);
 results.push({id:item.id,sourceSha256:createHash('sha256').update(bytes).digest('hex'),sourceBytes:bytes.length,shapes:loaded.recipe.parts.reduce((n,p)=>n+p.shapes.length,0),metrics:compiled.asset.metrics,compileMedianMs:sorted[7],compileP95Ms:sorted[14],rawMs:samples});
}
const report={ok:true,node:process.version,repeats:15,warmups:3,scope:'Node validation+voxelization only; excludes browser rebuild, meshing/upload, interaction latency and physical devices.',editorDemand:'Only explicit user correction in this corpus: enlarge shoulders 20%; completed with v1 shape edits. No voxel-brush user trial recorded.',results};
const dir=path.join(root,'artifacts/ai-native/e5-04');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'compile-cost.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(results.map(({id,compileMedianMs,compileP95Ms})=>({id,compileMedianMs,compileP95Ms})),null,2));
