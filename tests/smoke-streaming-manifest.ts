import assert from 'node:assert/strict';
import { buildBenchmarkManifest,cameraEvents,hash,compilerIdentity } from '../research/e6/manifest.mjs';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
for(const size of [50,500,5000])for(const pattern of ['shared','unique']) {
 const{manifest,bodies}=buildBenchmarkManifest(size,pattern);assert.equal(manifest.instances.length,size);assert.deepEqual(buildBenchmarkManifest(size,pattern).manifest,manifest);
 assert.equal(new Set(manifest.instances.map((item:{id:string})=>item.id)).size,size);
 assert.equal(manifest.assets.length,pattern==='unique'?size:Math.min(size/25,8));
 for(const asset of manifest.assets){assert.equal(hash(bodies.get(asset.sha256)),asset.sha256);assert.equal(Buffer.byteLength(bodies.get(asset.sha256)),asset.bytes);assert.ok(loadCharacterRecipe(bodies.get(asset.sha256)).ok);}
 for(const route of ['walk','sprint','teleport','oscillate']) {const events=cameraEvents(manifest,route);assert.equal(events[0].zone,0);assert.ok(events.every((event:{zone:number})=>event.zone>=0&&event.zone<size/25));if(route==='teleport')assert.ok(events.every((event:{hint:number|null})=>event.hint===null));}
}
assert.match(compilerIdentity.artifactSha256,/^[a-f0-9]{64}$/);assert.throws(()=>buildBenchmarkManifest(100));assert.throws(()=>buildBenchmarkManifest(50,'javascript'));
console.log('PASS streaming experiment manifests: deterministic 50/500/5000 worlds, true unique controls, content/byte integrity and camera hint contracts');
