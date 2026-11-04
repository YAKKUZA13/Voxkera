import assert from 'node:assert/strict';
import {assertResumeEnvironment} from '../research/e6/environment-guard.mjs';
const env={node:'v24.0.0',os:'test',arch:'x64',cpu:'test cpu',logicalCpus:8,browser:'1',backend:'software',harnessSha256:'a',compilerIdentity:{version:'0.1.0',schemaSha256:'b',artifactSha256:'c'},repetitions:10,renderer:{vendor:'x',renderer:'y',version:'z'},timerQuery:true};
assert.doesNotThrow(()=>assertResumeEnvironment(env,structuredClone(env)));
for(const key of Object.keys(env)){
 const changed=structuredClone(env);changed[key]=key==='renderer'?{...env.renderer,renderer:'different'}:key==='compilerIdentity'?{...env.compilerIdentity,artifactSha256:'changed'}:null;
 assert.throws(()=>assertResumeEnvironment(env,changed),new RegExp(key));
 const missing=structuredClone(env);delete missing[key];assert.throws(()=>assertResumeEnvironment(missing,env),new RegExp(key));
}
assert.deepEqual(env.renderer,{vendor:'x',renderer:'y',version:'z'});
console.log('PASS streaming resume: host/build/browser/renderer changes or missing provenance reject without mutating evidence');
