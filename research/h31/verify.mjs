import assert from 'node:assert/strict';
import { AdmissionQueue, ReadyLeases, policyIds } from './admission.mjs';
import { controlledAdmission as caps, controlledCases, controlledTrace, seedBase } from './fixtures.mjs';
import { simulate } from './controlled.mjs';
import { verifyEvents } from './oracle.mjs';

const queue = new AdmissionQueue('multi-resource', caps);
const a = { id: 'a', estimate: { packet: 100 }, priority: 'normal' };
const b = { id: 'b', estimate: { packet: 100 }, priority: 'high' };
assert.equal(queue.add(a, 0), null);
assert.equal(queue.add(b, 1), null);
assert.equal(queue.take(3).id, 'b');
queue.release('b');
assert.equal(queue.take(10).id, 'a');
assert.equal(queue.adjust('a', { packet: caps.totalBytes * 2 }), false);
assert.equal(queue.status().usage.packet, 100);
queue.release('a');
assert.throws(() => queue.release('a'), /Duplicate release/);
const ofAge = new AdmissionQueue('multi-resource', caps);
ofAge.add(a, 0);
ofAge.add(b, 1);
assert.equal(ofAge.take(100).id, 'a');
assert.throws(() => queue.add({ id: 'invalid', estimate: { source: -1 } }, 0), /non-negative/);

const leases = new ReadyLeases(2, 20);
assert.deepEqual(leases.acquire('a', 's', 20), { accepted: true, chargedBytes: 20 });
assert.deepEqual(leases.acquire('b', 's', 20), { accepted: true, chargedBytes: 0 });
assert.deepEqual(leases.acquire('c', 's', 20), { accepted: false, chargedBytes: 0 });
assert.deepEqual(leases.release('a'), { leaseId: 's', freedBytes: 0 });
assert.deepEqual(leases.acquire('c', 't', 1), { accepted: false, chargedBytes: 1 });
assert.deepEqual(leases.release('b'), { leaseId: 's', freedBytes: 20 });
assert.deepEqual(leases.status(), { slots: 0, bytes: 0, peakSlots: 2, peakBytes: 20 });
assert.throws(() => leases.release('b'), /without owner/);
const packet = Uint8Array.of(17, 33, 41);
const transferred = structuredClone({ leaseId: 'packet-1', packet }, { transfer: [packet.buffer] });
assert.equal(packet.byteLength, 0);
assert.equal(transferred.leaseId, 'packet-1');
assert.deepEqual(transferred.packet, Uint8Array.of(17, 33, 41));

const ownership = new AdmissionQueue('multi-resource', caps);
ownership.add({ id: 'template', estimate: { gpu: 100 } }, 0);
ownership.take(0);
assert.equal(ownership.transfer('template', { gpu: caps.byDomain.gpu + 1 }), false);
assert.equal(ownership.status().usage.gpu, 100);
assert.ok(ownership.transfer('template', { gpu: 100 }));
assert.equal(ownership.status().usage.gpu, 0);
assert.equal(ownership.status().extra.gpu, 100);
assert.throws(() => ownership.releaseOwned({ gpu: 101 }), /atomic transfer/);
ownership.releaseOwned({ gpu: 0 });

const coverage = {};
for (const fixture of controlledCases) {
  const trace = controlledTrace(fixture, seedBase);
  coverage[fixture.id] = {};
  for (const variant of policyIds) {
    const result = simulate(variant, fixture, trace);
    const weighted = variant === 'multi-resource';
    const proof = verifyEvents(result.events, trace, { maxActive: caps.maxActive,
      ...(weighted ? { readySlots: caps.readySlots, readyBytes: caps.readyBytes } : {}) });
    const admission = result.state.admission;
    assert.equal(admission.active + admission.waiting + Object.values(admission.usage).reduce((a, b) => a + b, 0), 0);
    assert.equal(Object.values(result.state.stages).reduce((a, b) => a + b, 0) + result.state.scratch, 0);
    coverage[fixture.id][variant] = { jobs: proof.jobs, events: result.events.length };
    if (fixture.cancelStages) {
      const phases = new Set(result.events.filter(event => event.kind === 'cancel_requested').map(event => event.physicalStage));
      for (const phase of ['queued', 'fetching', 'computing', 'ready', 'publishing']) assert.ok(phases.has(phase), phase);
    }
    if (fixture.timeout) assert.ok(result.events.some(event => event.kind === 'discarded' && event.reason === 'timeout'));
    if (fixture.loss) assert.ok(result.events.some(event => event.kind === 'fallback'));
    if (fixture.switchAt !== undefined) assert.ok(result.events.some(event => event.kind === 'cancelled' && event.reason === 'stale'));
    if (fixture.retry) assert.ok(result.events.some(event => event.kind === 'retry'));
    if (fixture.huge && weighted) assert.ok(result.events.some(event => event.kind === 'rejected' && event.reason === 'oversized'));
  }
}

const case1 = controlledCases.find(fixture => fixture.timeout);
const trace = controlledTrace(case1, seedBase);
const { events } = simulate('count-only', case1, trace);
const published = events.find(event => event.kind === 'published');
const terminalAt = events.indexOf(published);
const mutate = (i, event) => [...events.slice(0, i), event, ...events.slice(i)];
assert.throws(() => verifyEvents(mutate(terminalAt, published), trace), /terminal/);
const aborted = events.findIndex(event => event.kind === 'cancel_requested');
assert.throws(() => verifyEvents(mutate(aborted + 1,
  { ...events[aborted], kind: 'reservation_released' }), trace), /resource is alive/);
const cancelled = events.findIndex(event => event.kind === 'cancelled' && event.jobId === events[aborted].jobId);
const latePublication = events.map((event, index) => index === cancelled ? { ...event, kind: 'published' } : event);
assert.throws(() => verifyEvents(latePublication, trace), /Stale or cancelled result published/);
console.log(JSON.stringify({ passed: true, assertions: 'queue, lease, matrix and three log mutations', coverage }, null, 2));

