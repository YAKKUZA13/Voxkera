import assert from 'node:assert/strict';
import {createReviewPlan,createShoulderPlan,REVIEW_LIMITS} from '../scripts/ai-native/review-plan.mjs';
const noMotion=createReviewPlan({clips:[]});assert.equal(noMotion.shots.length,22);assert.deepEqual(noMotion.poses,[{clip:null,time:0}]);
const clips=[{id:'loop',duration:2,loop:true},{id:'once',duration:1,loop:false}],plan=createReviewPlan({clips});
assert.equal(plan.shots.length,32);assert.deepEqual(plan.poses.slice(1,6).map(p=>p.time),[0,.5,1,1.5,2]);
assert.deepEqual(plan.endpointSemantics.map(p=>p.end),['wraps to start','samples final pose']);
assert.equal(plan.shots.filter(shot=>shot.category==='readability').length,6);assert.ok(plan.shots.filter(shot=>shot.category==='motion').every(shot=>shot.attachments));
assert.equal(new Set(plan.shots.map(shot=>shot.file)).size,plan.shots.length);assert.ok(plan.shots.every(shot=>/^shot-\d{4}\.png$/.test(shot.file)));
const maximum=createReviewPlan({clips:Array.from({length:32},(_,i)=>({id:'clip-'+i,duration:60,loop:true}))});assert.equal(maximum.shots.length,182);assert.ok(maximum.pixels<=REVIEW_LIMITS.pixels);
assert.throws(()=>createReviewPlan({clips:Array(33).fill(clips[0])}),e=>e.code==='ReviewBudget');
for(const duration of [0,-1,Infinity,NaN,61])assert.throws(()=>createReviewPlan({clips:[{id:'bad',duration,loop:false}]}),e=>e.code==='InvalidPose');
assert.deepEqual(createReviewPlan({clips}),plan);
console.log('PASS review plan: fixed three passes/five views, true game buffers, all clips/quarters/end semantics, safe filenames and worst-case capture/pixel budgets');

const shoulder = createShoulderPlan({clips});
assert.equal(shoulder.version, 'shoulder-rest-v1');
assert.deepEqual(shoulder.shots.map(s => [s.view, s.pass, s.pose.clip]), [
  ['front', 'neutral', null], ['front', 'silhouette', null], ['three-quarter', 'neutral', null],
]);
assert.equal(shoulder.pixels, 3 * 512 ** 2);
assert.equal(shoulder.poses.length, 1);
assert.deepEqual(shoulder.endpointSemantics, []);
assert.equal(shoulder.shots[2].attachments, true);
assert.deepEqual(createReviewPlan({clips}),plan);
