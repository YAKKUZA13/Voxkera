import assert from 'node:assert/strict';
import fs from 'node:fs';
import {NullEngine} from '@babylonjs/core/Engines/nullEngine.js';
import {Scene} from '@babylonjs/core/scene.js';
import {ArcRotateCamera} from '@babylonjs/core/Cameras/arcRotateCamera.js';
import {Vector3} from '@babylonjs/core/Maths/math.vector.js';
import {createCaptureReview} from '../examples/character/src/capture-review.js';
const engine=new NullEngine({renderWidth:512,renderHeight:512}),scene=new Scene(engine),camera=new ArcRotateCamera('test',0,1,5,Vector3.Zero(),scene);scene.activeCamera=camera;
const host=createCaptureReview(scene,camera),text=fs.readFileSync('tests/fixtures/warden.json','utf8');
const first=await host.load(text),counts=host.stats();assert.match(first.sourceHash,/^[a-f0-9]{64}$/);
for(let repeat=0;repeat<3;repeat++){await host.load(text);assert.deepEqual(host.stats(),counts);}
await assert.rejects(host.load('{}'));assert.deepEqual(host.stats(),counts);
await assert.rejects(host.load(' '.repeat(1000001)));assert.deepEqual(host.stats(),counts);
const recipe=JSON.parse(text),clip=recipe.clips[0];
host.frame([{clip:null,time:0},{clip:clip.id,time:clip.duration}],true);
for(const pass of ['neutral','silhouette','albedo'] as const){const state=host.shot({pose:{clip:clip.id,time:clip.duration*.5},pass,view:'game',attachments:true});assert.equal(state.sourceHash,first.sourceHash);assert.equal(state.attachments.length,recipe.sockets.length);assert.ok(state.attachments.every(item=>item.error<1e-6));assert.ok(state.finiteTransforms);}
assert.throws(()=>host.frame([]));assert.throws(()=>host.frame(Array(162).fill({clip:null,time:0})));
assert.throws(()=>host.shot({pose:{clip:clip.id,time:clip.duration+1},pass:'neutral',view:'game',attachments:false}));
const alternate=structuredClone(recipe);alternate.id='alternate';
const races=await Promise.allSettled([host.load(text),host.load(JSON.stringify(alternate))]);assert.equal(races[0].status,'rejected');assert.equal(races[1].status,'fulfilled');assert.notEqual(host.stats().sourceHash,first.sourceHash);
const pending=host.load(text);host.dispose();await assert.rejects(pending,/disposed/);host.dispose();assert.deepEqual([scene.meshes.length,scene.transformNodes.length,scene.materials.length,scene.lights.length],[0,0,0,0]);
scene.dispose();engine.dispose();console.log('PASS capture host: strict input, pose/work guards, all-socket anchors, repeated replacement, competing sources and dispose-during-hash cleanup');
