import assert from 'node:assert/strict';
import { join,resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { here, tasks, records, materialize, protocol, hash, evaluate } from './common.mjs';

const folder = process.argv[2] ? resolve(process.argv[2]) : join(here,'results');
function complete(file) {
  const events = records(join(folder,file));
  assert.equal(events.length,tasks.length*4);
  return events.filter((event,i) => {
    if (i%2===0) {
      assert.equal(event.event,'started');
      assert.equal(events[i+1].id,event.id);
      return false;
    }
    assert.equal(event.event,'finished');
    assert.ok(event.ms>0);
    return true;
  });
}
const calls = complete('calls.ndjson');
const measurements = complete('measurements.ndjson');
const expected = tasks.flatMap(([task],i) =>
  (i%2 ? ['runner','ordinary'] : ['ordinary','runner']).map(mode=>mode+'-'+task));
assert.deepEqual(calls.map(c=>c.id),expected);
assert.deepEqual(measurements.map(c=>c.id),expected);
assert.equal(new Set(measurements.map(m=>m.revision)).size,1);
const fingerprint = protocol();
const rows = calls.map((call,i) => {
  const m = measurements[i];
  const {candidate,proposal,mode} = materialize(folder,call);
  assert.equal(m.benchmark,fingerprint);
  assert.equal(m.candidateHash,hash(candidate));
  assert.equal(m.error,undefined);
  const passes = m.passes.map((_,j)=>evaluate(join(folder,m.id+'-'+j+'.ndjson'),proposal,mode));
  assert.deepEqual(passes,m.passes);
  assert.equal(passes.length,passes[0].pass && passes[0].selected ? 2 : 1);
  assert.equal(m.accepted,passes.length===2 && passes.every(p=>p.pass && p.selected));
  assert.equal(existsSync(join(folder,m.id+'.patch')),mode==='runner' && m.accepted);
  if (m.id.endsWith('-negative')) assert.ok(!m.accepted);
  const {input_tokens:input,cached_input_tokens:cached,output_tokens:output} = call.usage;
  assert.ok([input,cached,output].every(x=>Number.isSafeInteger(x) && x>=0) && cached<=input);
  return {id:m.id,mode,input,cached,output,tokens:input+output,ms:m.ms+call.ms,
    selected:passes[0].selected,accepted:m.accepted, gain:passes[0].gain,
    rss:Math.max(...passes.flatMap(p=>p.arms.map(a=>a.rss))),
    allocations:passes[0].arms[1].allocations, reasons:passes.flatMap(p=>p.regressions)};
});
console.table(rows.map(({id,ms,tokens,selected,accepted,gain,reasons})=>({
  id,ms:Math.round(ms),tokens,selected,accepted,gainPct:(100*gain).toFixed(2),reasons:reasons.join(',')})));
function summary(mode) {
  const group = rows.filter(r=>r.mode===mode);
  const sum = key => group.reduce((s,r)=>s+Number(r[key]),0);
  const accepted = sum('accepted');
  const times = group.map(r=>r.ms).sort((a,b)=>a-b);
  return {mode,selected:sum('selected'),accepted,input:sum('input'),cached:sum('cached'),output:sum('output'),
    tokens:sum('tokens'),ms:sum('ms'),p95Ms:times[Math.ceil(times.length*.95)-1],
    rss:Math.max(...group.map(r=>r.rss)),allocations:sum('allocations')/group.length,
    tokensPerSuccess:accepted ? sum('tokens')/accepted : null,msPerSuccess:accepted ? sum('ms')/accepted : null};
}
console.log(['ordinary','runner'].map(summary));
