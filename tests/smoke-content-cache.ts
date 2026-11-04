import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildAssetManifest,validateAssetManifest,parseAssetManifest,contentKey,CompiledContentCache,fetchLocalAsset} from '../research/e6/content-cache.mjs';
const text=fs.readFileSync('tests/fixtures/warden.json','utf8'),compiler={version:'0.1.0-test',schemaSha256:'a'.repeat(64),artifactSha256:'b'.repeat(64)};
const built=await buildAssetManifest([{id:'first',text,dependencies:[]},{id:'alias',text:JSON.stringify(JSON.parse(text)),dependencies:[]}],compiler);
assert.equal(built.contents.size,1);assert.equal(built.manifest.assets[0].sha256,built.manifest.assets[1].sha256);assert.ok(parseAssetManifest(JSON.stringify(built.manifest)).ok);
const options={expectedCompiler:compiler};
let reads=0;const read=async entry=>{reads++;return new TextEncoder().encode(built.contents.get(entry.sha256));};const cache=new CompiledContentCache(built.manifest,read,options);
const[first,alias]=await Promise.all([cache.get('first'),cache.get('alias')]);assert.equal(first,alias);assert.equal(reads,1);assert.ok(Object.isFrozen(first.character.root.voxels));assert.throws(()=>{first.recipe.id='mutated';},TypeError);
const changed=structuredClone(built.manifest);changed.compiler.artifactSha256='c'.repeat(64);assert.notEqual(contentKey(changed,changed.assets[0]),contentKey(built.manifest,built.manifest.assets[0]));
for(const mutation of [
 m=>{m.assets[0].path='https://invalid.example/exfil';},m=>{m.assets[0].dependencies=['missing'];},m=>{m.assets[0].dependencies=['alias'];m.assets[1].dependencies=['first'];},m=>{m.assets[0].dialect='character-v2';},m=>{m.assets[0].bytes=1000001;},m=>{m.assets[0].extra='execute';},m=>{m.assets[1].bytes++;},
]){const input=structuredClone(built.manifest);mutation(input);assert.ok(!validateAssetManifest(input).ok);}
assert.throws(()=>new CompiledContentCache(changed,read,options),e=>e.code==='CompilerMismatch');
const tampered=new CompiledContentCache(built.manifest,async entry=>{const data=await read(entry);data[0]=data[0]===32?123:32;return data;},options);await assert.rejects(tampered.get('first'),e=>e.code==='ContentHashMismatch');assert.equal(tampered.stats().entries,0);
let release;const held=new Promise<void>(resolve=>{release=resolve;});const cancelled=new CompiledContentCache(built.manifest,async entry=>{await held;return read(entry);},options);const pending=cancelled.get('first');cancelled.clear();release();await assert.rejects(pending,e=>e.code==='CacheInvalidated');assert.equal(cancelled.stats().entries,0);
const tiny=new CompiledContentCache(built.manifest,read,{...options,maxBytes:1});await assert.rejects(tiny.get('first'),e=>e.code==='CacheBudget');assert.equal(tiny.stats().entries,0);
const modified=JSON.parse(text);modified.palette[0].color=[.1,.2,.3];const independent=await buildAssetManifest([{id:'first',text,dependencies:[]},{id:'second',text:JSON.stringify(modified),dependencies:[]}],compiler);
let isolatedReads=0;const readIndependent=async entry=>{isolatedReads++;return new TextEncoder().encode(independent.contents.get(entry.sha256));};const lru=new CompiledContentCache(independent.manifest,readIndependent,{...options,maxEntries:1});
await lru.get('first');await lru.get('second');assert.equal(lru.stats().entries,1);await lru.get('first');assert.equal(isolatedReads,3,'Evicted CPU content reloads');
let unlock;const barrier=new Promise<void>(resolve=>{unlock=resolve;});const concurrent=new CompiledContentCache(independent.manifest,async entry=>{await barrier;return readIndependent(entry);},{...options,maxPending:1});
const inFlight=concurrent.get('first');await assert.rejects(concurrent.get('second'),e=>e.code==='CacheConcurrencyBudget');concurrent.clear();await assert.rejects(concurrent.get('second'),e=>e.code==='CacheConcurrencyBudget');unlock();await assert.rejects(inFlight,e=>e.code==='CacheInvalidated');assert.equal(concurrent.stats().pending,0);
const deep=structuredClone(built.manifest);deep.assets=Array.from({length:5000},(_,index)=>({...structuredClone(built.manifest.assets[0]),id:`node-${index}`,dependencies:index?[`node-${index-1}`]:[]}));assert.ok(validateAssetManifest(deep).ok);const dag=new CompiledContentCache(deep,read,options);await dag.get('node-4999');assert.equal(dag.stats().entries,1,'Iterative deep DAG reuses aliased content');
const entry=built.manifest.assets[0],data=await read(entry);const fetched=await fetchLocalAsset(entry,{origin:'http://127.0.0.1/',fetcher:async()=>new Response(data,{headers:{'content-length':String(data.byteLength)}})});assert.equal(fetched.byteLength,data.byteLength);
await assert.rejects(fetchLocalAsset(entry,{origin:'https://invalid.example/',fetcher:async()=>{throw new Error('Must not fetch');}}),e=>e.code==='LocalOriginOnly');
await assert.rejects(fetchLocalAsset(entry,{origin:'http://localhost/',fetcher:async()=>new Response(new Uint8Array(data.byteLength+1))}),e=>e.code==='AssetByteLimit');
console.log('PASS content manifests/cache: canonical alias reuse, strict paths/DAG/limits, compiler keys, hash rejection, immutable CPU assets, invalidation and bounded streams');
