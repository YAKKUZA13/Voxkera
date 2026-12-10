import assert from 'node:assert/strict';
import fs from 'node:fs';
import {NullEngine} from '@babylonjs/core/Engines/nullEngine.js';
import {Scene} from '@babylonjs/core/scene.js';
import {compileCharacterAsset} from '@voxkera/voxel-core';
import {createCharacterAssetTemplate} from '@voxkera/voxel-babylon';
import {ResourceLeaseCache} from '../research/e6/resource-leases.mjs';
import {createBoundedRegions} from '../research/e6/viewer/bounded-regions.js';
let resolve;const held=new Promise<any>(ready=>{resolve=ready;});let creates=0,disposes=0,aborts=0;
const shared=new ResourceLeaseCache(async(_key,signal)=>{creates++;signal.addEventListener('abort',()=>aborts++);return held;});
const a=shared.acquire('one'),b=shared.acquire('one');await Promise.resolve();assert.equal(creates,1);a.release();assert.equal(aborts,0);
resolve({value:{id:'one'},costBytes:5,dispose:()=>disposes++});await assert.rejects(a.ready,e=>e.name==='AbortError');assert.equal((await b.ready).id,'one');b.release();assert.equal(disposes,0);shared.close();assert.equal(disposes,1);
let lateResolve;const lateHeld=new Promise<any>(ready=>{lateResolve=ready;});let lateDisposed=0;
const late=new ResourceLeaseCache(async()=>lateHeld,{maxPending:1});const lateLease=late.acquire('late');await Promise.resolve();lateLease.release();assert.throws(()=>late.acquire('new'),e=>e.code==='ConcurrencyBudget');
lateResolve({value:'orphan',costBytes:5,dispose:()=>lateDisposed++});await assert.rejects(lateLease.ready,e=>e.name==='AbortError');await Promise.resolve();assert.equal(lateDisposed,1);assert.equal(late.stats().retainedBytes,0);late.close();
let freed=0,calls=0;const pinned=new ResourceLeaseCache(async key=>{calls++;return{value:key,costBytes:6,dispose:()=>freed++};},{maxBytes:10,maxEntries:2,estimateBytes:()=>6});
const first=pinned.acquire('first');await first.ready;assert.throws(()=>pinned.acquire('second'),e=>e.code==='ResourceBudget');assert.equal(calls,1);first.release();
const second=pinned.acquire('second');await second.ready;assert.equal(freed,1);pinned.close();assert.equal(freed,1);assert.equal(await second.ready,'second');assert.throws(()=>pinned.acquire('third'),e=>e.code==='CacheClosed');second.release();second.release();assert.equal(freed,2);assert.equal(pinned.stats().retainedBytes,0);
let actualFreed=0;const underestimated=new ResourceLeaseCache(async key=>({value:key,costBytes:7,dispose:()=>actualFreed++}),{maxBytes:10});const keep=underestimated.acquire('keep');await keep.ready;const excess=underestimated.acquire('excess');await assert.rejects(excess.ready,e=>e.code==='ResourceBudget');assert.equal(actualFreed,1);assert.equal(await keep.ready,'keep');keep.release();underestimated.close();assert.equal(actualFreed,2);
let attempts=0;const retry=new ResourceLeaseCache(async()=>{if(++attempts===1)throw new Error('Injected load failure');return{value:1,costBytes:1,dispose:()=>{}};});const failed=retry.acquire('key');await assert.rejects(failed.ready,/Injected/);failed.release();const recovered=retry.acquire('key');assert.equal(await recovered.ready,1);recovered.release();retry.close();
let cleanupAttempts=0;const cleanup=new ResourceLeaseCache(async()=>({value:1,costBytes:5,dispose:()=>{if(++cleanupAttempts===1)throw new Error('Injected disposer failure');}}));const cleanupLease=cleanup.acquire('key');await cleanupLease.ready;cleanupLease.release();assert.throws(()=>cleanup.close(),AggregateError);assert.equal(cleanup.stats().retainedBytes,5);cleanup.close();assert.equal(cleanup.stats().retainedBytes,0);
// Real renderer adapter: closing the cache never invalidates the second owner's actor.
const engine=new NullEngine(),scene=new Scene(engine),compiled=compileCharacterAsset(JSON.parse(fs.readFileSync('tests/fixtures/warden.json','utf8')));assert.ok(compiled.ok);
const resources=new ResourceLeaseCache(async()=>{const template=createCharacterAssetTemplate(scene,compiled.asset);return{value:template,costBytes:1024,inUse:()=>template.liveInstances>0,dispose:()=>template.dispose()};},{maxBytes:2048});
const lease1=resources.acquire('scene-1:compiler-hash:warden'),lease2=resources.acquire('scene-1:compiler-hash:warden');const template1=await lease1.ready,template2=await lease2.ready;assert.equal(template1,template2);
const actor1=template1.instantiate(),actor2=template2.instantiate(),outliving=template2.instantiate();actor2.root.position.x=10;actor1.dispose();lease1.release();resources.close();assert.equal(actor2.root.isDisposed(),false);assert.equal(template2.liveInstances,2);assert.equal(actor2.root.position.x,10);actor2.dispose();lease2.release();assert.equal(resources.stats().retainedBytes,1024);assert.equal(resources.stats().pinned,1);assert.equal(outliving.root.isDisposed(),false);outliving.dispose();resources.collect();
assert.equal(scene.meshes.length,0);assert.equal(scene.transformNodes.length,0);assert.equal(scene.materials.length,0);assert.equal(resources.stats().retainedBytes,0);
const makeAsset = (id: string) => ({ id, sha256: id, bytes: 100 });
const regionIds = ['current', 'slow', 'next'];
let unblock: () => void = () => {}, notify: () => void = () => {};
const started = new Promise<void>(resolve => { notify = resolve; });
const blocked = new Promise<void>(resolve => { unblock = resolve; });
const regions = createBoundedRegions({
  assets: regionIds.map(makeAsset),
  instances: regionIds.map((id, zone) => ({ id, zone, assetId: id, position: [zone, 0, 0] })),
}, async asset => {
  if (asset.id === 'slow') { notify(); await blocked; }
  return createCharacterAssetTemplate(scene, compiled.asset);
});
const [current] = await regions.activate(0);
const obsolete = regions.activate(1);
await started;
const next = regions.activate(2);
assert.ok(current.root.isEnabled(), 'Previous region must stay visible while the next is prepared');
unblock();
await assert.rejects(obsolete, { name: 'AbortError' });
const [replacement] = await next;
assert.ok(current.root.isDisposed());
assert.equal(replacement.root.position.x, 2);
assert.equal(regions.stats().activeInstances, 1);
regions.close();
assert.equal(regions.stats().retainedBytes, 0);
assert.deepEqual([scene.meshes.length, scene.transformNodes.length, scene.materials.length], [0, 0, 0]);
scene.dispose();engine.dispose();
console.log('PASS resource leases: shared cancellation isolation, late orphan disposal, preflight/actual budgets, pinned LRU, retry/cleanup failure and real live-instance ownership');
