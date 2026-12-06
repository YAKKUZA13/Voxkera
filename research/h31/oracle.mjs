import assert from 'node:assert/strict';

const terminalKinds = ['published', 'cancelled', 'failed', 'rejected'];
const starts = { fetch_started: 'fetch', compute_started: 'compute', publish_started: 'publish' };
const ends = { fetch_settled: 'fetch', compute_settled: 'compute', publish_settled: 'publish' };

export function verifyEvents(events, expected, options = {}) {
  const planned = new Map(expected.map(job => [job.id, job]));
  const jobs = new Map(), ready = new Map(), source = new Map(), transfers = new Set();
  const physicalReady = new Map(), physicalSource = new Map(), owners = new Set();
  let time = -Infinity, generation = 0, readyBytes = 0, peakReady = 0, peakEntries = 0;
  let slots = 0, peakReservedJobs = 0;
  const counters = { published: 0, cancelled: 0, failed: 0, rejected: 0 };
  const shared = { duplicateReadyCharge: 0, duplicateSourceCharge: 0 };

  function acquire(ledger, locations, event, bytes) {
    assert.ok(!locations.has(event.jobId));
    const key = event.leaseId;
    const existing = ledger.get(key);
    const charged = existing ? 0 : bytes;
    assert.equal(event.chargedBytes, charged, event.jobId + ' physical charge');
    if (existing) {
      assert.equal(existing.bytes, bytes);
      existing.count++;
    } else {
      ledger.set(key, { count: 1, bytes });
    }
    locations.set(event.jobId, key);
    return charged;
  }

  function release(ledger, locations, event) {
    assert.equal(locations.get(event.jobId), event.leaseId);
    const resource = ledger.get(event.leaseId);
    assert.ok(resource?.count > 0);
    const freed = --resource.count === 0 ? resource.bytes : 0;
    assert.equal(event.freedBytes, freed, event.jobId + ' physical release');
    if (!resource.count) ledger.delete(event.leaseId);
    locations.delete(event.jobId);
    return freed;
  }

  for (const event of events) {
    assert.ok(event.at >= time, 'Nonmonotonic trace');
    time = event.at;
    if (event.kind === 'scene_changed') {
      assert.equal(event.generation, ++generation);
      continue;
    }
    if (event.kind === 'offered') {
      const fixture = planned.get(event.jobId);
      assert.ok(fixture && !jobs.has(event.jobId), 'Missing or duplicate offered job');
      assert.equal(event.required, fixture.required);
      assert.equal(event.generation, fixture.generation);
      jobs.set(event.jobId, { fixture, physical: null, reservation: false, terminal: false, cancelled: false, published: false });
      continue;
    }
    const job = jobs.get(event.jobId);
    assert.ok(job, 'Event has no offered job');
    assert.equal(event.generation, job.fixture.generation);
    if (event.kind === 'owner_released') {
      assert.ok(job.published && owners.delete(event.jobId), 'Unowned or repeated scene release');
      continue;
    }
    assert.ok(!job.terminal, 'Event after terminal: ' + event.kind + ' ' + event.jobId);

    if (event.kind === 'admitted') {
      assert.ok(!job.reservation);
      job.reservation = true;
      slots++;
      peakReservedJobs = Math.max(peakReservedJobs, slots);
    }
    if (starts[event.kind]) {
      assert.ok((job.reservation || options.publicBaseline) && !job.physical && !job.cancelled,
        'Cannot start physical work without admission, after cancellation or in two stages at once');
      if (event.kind === 'publish_started') assert.ok(ready.has(event.jobId));
      job.physical = starts[event.kind];
      if (event.kind === 'compute_started' && event.transfer === 'ownership') {
        assert.ok(source.has(event.jobId));
        assert.ok(!transfers.has(event.sourceId), 'Duplicate physical buffer transfer');
        transfers.add(event.sourceId);
      }
    }
    if (ends[event.kind]) {
      assert.equal(job.physical, ends[event.kind], 'Settlement without physical work');
      job.physical = null;
    }
    if (event.kind === 'source_acquired') {
      const charged = acquire(physicalSource, source, event, job.fixture.actual.source);
      if (!charged) shared.duplicateSourceCharge++;
    }
    if (event.kind === 'source_released') {
      assert.notEqual(job.physical, 'compute', 'Source released before actual settle');
      release(physicalSource, source, event);
    }
    if (event.kind === 'ready_accepted') {
      assert.ok(!job.cancelled && !job.physical && job.fixture.generation === generation);
      const charged = acquire(physicalReady, ready, event, event.readyBytes);
      if (!charged) shared.duplicateReadyCharge++;
      readyBytes += charged;
      peakReady = Math.max(peakReady, readyBytes);
      peakEntries = Math.max(peakEntries, ready.size);
      if (options.readyBytes !== undefined) assert.ok(readyBytes <= options.readyBytes);
      if (options.readySlots !== undefined) assert.ok(ready.size <= options.readySlots);
    }
    if (event.kind === 'cancel_requested') {
      assert.equal(job.cancelled, false);
      job.cancelled = true;
    }
    if (event.kind === 'lease_released') {
      assert.ok(!job.physical, 'Ready lease released during physical work');
      readyBytes -= release(physicalReady, ready, event);
      assert.ok(readyBytes >= 0);
    }
    if (event.kind === 'reservation_released') {
      assert.ok(job.reservation && !job.physical && !ready.has(event.jobId) && !source.has(event.jobId),
        'Reservation released while resource is alive');
      job.reservation = false;
      assert.ok(--slots >= 0);
    }
    if (terminalKinds.includes(event.kind)) {
      assert.ok(!job.reservation && !job.physical && !ready.has(event.jobId) && !source.has(event.jobId));
      if (event.kind === 'published') {
        assert.ok(!job.cancelled && job.fixture.generation === generation, 'Stale or cancelled result published');
        assert.equal(job.published, false);
        job.published = true;
        owners.add(event.jobId);
      }
      job.terminal = true;
      counters[event.kind]++;
    }
  }

  assert.equal(jobs.size, planned.size);
  assert.ok([...jobs.values()].every(value => value.terminal), 'Job without terminal result');
  for (const map of [ready, source, physicalReady, physicalSource, owners]) assert.equal(map.size, 0);
  assert.equal(readyBytes + slots, 0);
  if (options.maxActive !== undefined) assert.ok(peakReservedJobs <= options.maxActive);
  return { passed: true, jobs: jobs.size, ...counters, peakReadyBytes: peakReady, peakReadySlots: peakEntries,
    peakReservedJobs, uniqueTransfers: transfers.size, ...shared };
}

export function summarizeEvents(events) {
  const offered = new Map(), admitted = new Map(), totals = {};
  const wait = [], ready = [], completion = [], requiredReady = [], lowWait = [], highWait = [];
  let latest = 0, requiredOffered = 0, requiredPublished = 0, cancelledPhysicalSettled = 0;
  const reasons = {};
  for (const event of events) {
    if (event.kind === 'offered') {
      offered.set(event.jobId, event);
      requiredOffered += Number(event.required);
    }
    if (event.kind === 'admitted') {
      admitted.set(event.jobId, event.at);
      const delay = event.at - offered.get(event.jobId).at;
      wait.push(delay);
      (event.priority === 'high' ? highWait : lowWait).push(delay);
    }
    if (event.kind === 'ready_accepted') ready.push(event.at - offered.get(event.jobId).at);
    if (event.kind === 'discarded') cancelledPhysicalSettled++;
    if (terminalKinds.includes(event.kind)) {
      totals[event.kind] = (totals[event.kind] ?? 0) + 1;
      latest = Math.max(latest, event.at);
      const duration = event.at - offered.get(event.jobId).at;
      completion.push(duration);
      if (event.kind === 'published' && event.required) {
        requiredPublished++;
        requiredReady.push(duration);
      }
      if (event.reason) reasons[event.reason] = (reasons[event.reason] ?? 0) + 1;
    }
  }
  const elapsed = latest - Math.min(...[...offered.values()].map(row => row.at));
  return { offered: offered.size, requiredOffered, requiredPublished, admitted: admitted.size, ...totals, reasons,
    throughput: elapsed > 0 ? 1000 * (totals.published ?? 0) / elapsed : null,
    usefulThroughput: elapsed > 0 ? 1000 * requiredPublished / elapsed : null,
    requiredCompletionFraction: requiredPublished / Math.max(1, requiredOffered),
    waitMs: distribution(wait), readyMs: distribution(ready), fullMs: distribution(completion),
    requiredReadyMs: distribution(requiredReady), byPriorityWaitMs: { high: distribution(highWait), normal: distribution(lowWait) },
    cancelledPhysicalSettled };
}

export function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const pick = p => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
  return { n: sorted.length, p50: pick(.5), p95: pick(.95), p99: pick(.99), max: sorted.at(-1) ?? null };
}

