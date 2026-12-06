import { AdmissionQueue, ReadyLeases } from './admission.mjs';
import { controlledAdmission as limits } from './fixtures.mjs';

export function simulate(policy, fixture, trace) {
  const events = [], jobs = new Map(), pending = new Map(), transfers = new Set();
  const admission = new AdmissionQueue(policy, limits);
  const controlled = policy === 'multi-resource';
  const ready = new ReadyLeases(controlled ? limits.readySlots : Infinity, controlled ? limits.readyBytes : Infinity);
  const sources = new ReadyLeases(Infinity, Infinity), owned = new ReadyLeases(Infinity, Infinity);
  const stageCount = { fetch: 0, compute: 0, upload: 0 };
  const peaks = { sourceBytes: 0, scratchBytes: 0, packetBytes: 0, gpuBytes: 0, accountedBytes: 0,
    fetch: 0, compute: 0, upload: 0, waitingAgeMs: 0, overcommitBytes: 0 };
  let at = 0, scratch = 0, generation = 0, overcommitSamples = 0;
  let accountedNow = 0, lastAccountedAt = 0, overcommitDurationMs = 0;
  let recoveryAt = null;
  const burstEnd = fixture.initialMs + fixture.burstMs;
  const emit = (kind, job, extra = {}) => events.push({ kind, at, jobId: job?.id ?? null,
    generation: job?.generation ?? generation, priority: job?.priority ?? null, required: job?.required ?? false,
    stage: 'template-upload', ...extra });
  const schedule = (time, op) => {
    const tasks = pending.get(time) ?? [];
    tasks.push(op);
    pending.set(time, tasks);
  };

  function account(barePacket = 0) {
    const sourceBytes = sources.bytes, packetBytes = ready.bytes + barePacket, gpuBytes = owned.bytes;
    peaks.sourceBytes = Math.max(peaks.sourceBytes, sourceBytes);
    peaks.scratchBytes = Math.max(peaks.scratchBytes, scratch);
    peaks.packetBytes = Math.max(peaks.packetBytes, packetBytes);
    peaks.gpuBytes = Math.max(peaks.gpuBytes, gpuBytes);
    const accounted = sourceBytes + scratch + packetBytes + gpuBytes;
    accountedNow = accounted;
    peaks.accountedBytes = Math.max(peaks.accountedBytes, accounted);
    const excess = Math.max(0, accounted - limits.totalBytes);
    if (excess) overcommitSamples++;
    peaks.overcommitBytes = Math.max(peaks.overcommitBytes, excess);
    for (const stage of Object.keys(stageCount)) peaks[stage] = Math.max(peaks[stage], stageCount[stage]);
    const queueAge = admission.waiting.length ? at - admission.waiting[0].at : 0;
    peaks.waitingAgeMs = Math.max(peaks.waitingAgeMs, queueAge);
  }

  function releaseReady(job, reason) {
    if (!ready.holders.has(job.id)) return;
    emit('lease_released', job, { ...ready.release(job.id), reason });
  }
  function releaseSource(job) {
    if (!sources.holders.has(job.id)) return;
    const value = sources.release(job.id);
    emit('source_released', job, value);
  }
  function finish(job, outcome, reason) {
    if (job.terminal) throw new Error('Already terminal ' + job.id);
    releaseReady(job, outcome);
    releaseSource(job);
    if (admission.active.has(job.id)) {
      admission.release(job.id);
      emit('reservation_released', job);
    }
    job.terminal = outcome;
    job.state = 'terminal';
    emit(outcome, job, { reason });
    account();
  }

  function cancel(job, reason) {
    if (!job || job.terminal || job.cancelled) return;
    job.cancelled = true;
    job.reason = reason;
    emit('cancel_requested', job, { reason, physicalStage: job.state });
    if (job.state === 'queued') admission.cancelWaiting(job.id);
    if (!['fetching', 'computing', 'publishing'].includes(job.state)) finish(job, 'cancelled', reason);
  }

  function fetch(job) {
    job.state = 'fetching';
    stageCount.fetch++;
    emit('fetch_started', job);
    account();
    schedule(at + job.fetch, () => {
      stageCount.fetch--;
      emit('fetch_settled', job);
      if (job.cancelled) return finish(job, 'cancelled', job.reason);
      if (job.error === 'fetch') {
        if (!job.retry) return finish(job, 'failed', 'fetch-error');
        job.error = undefined;
        emit('retry', job, { reason: 'fetch-error' });
        job.state = 'admitted';
        return;
      }
      emit('source_acquired', job, { leaseId: job.sourceId,
        chargedBytes: sources.acquire(job.id, job.sourceId, job.actual.source).chargedBytes });
      job.state = 'fetched';
      account();
    });
    if (job.cancellationStage === 'fetch') cancel(job, 'test-cancel');
  }

  function compute(job) {
    job.state = 'computing';
    stageCount.compute++;
    scratch += job.actual.scratch;
    if (!fixture.share) transfers.add(job.sourceId);
    emit('compute_started', job, { sourceId: job.sourceId, transfer: fixture.share ? 'shared-reference' : 'ownership' });
    account();
    if (job.late) schedule(at + 30, () => cancel(job, 'timeout'));
    if (job.cancellationStage === 'compute') cancel(job, 'test-cancel');
    schedule(at + job.compute, () => {
      stageCount.compute--;
      scratch -= job.actual.scratch;
      emit('compute_settled', job, { leaseId: job.packetId });
      releaseSource(job);
      if (job.cancelled || job.generation !== generation) {
        emit('discarded', job, { reason: job.reason ?? 'stale', leaseId: job.packetId });
        return finish(job, 'cancelled', job.reason ?? 'stale');
      }
      if (job.error === 'compute') return finish(job, 'failed', 'worker-error');
      const bytes = job.actual.packet;
      const charge = ready.resources.has(job.packetId) ? 0 : bytes;
      account(charge);
      emit('reconciled', job, { estimated: job.estimate.packet, actual: bytes, charge });
      if (!admission.adjust(job.id, { packet: charge, gpu: job.actual.gpu })) {
        emit('ready_rejected', job, { leaseId: job.packetId, readyBytes: bytes, reason: 'actual-over-budget' });
        return finish(job, 'rejected', 'actual-over-budget');
      }
      const accepted = ready.acquire(job.id, job.packetId, bytes);
      if (!accepted.accepted) {
        emit('ready_rejected', job, { leaseId: job.packetId, readyBytes: bytes, reason: 'ready-capacity' });
        return finish(job, 'rejected', 'ready-capacity');
      }
      job.state = 'ready';
      emit('ready_accepted', job, { leaseId: job.packetId, readyBytes: bytes, chargedBytes: accepted.chargedBytes });
      account();
      if (job.cancellationStage === 'ready') cancel(job, 'test-cancel');
    });
  }

  function publish(job) {
    job.state = 'publishing';
    emit('publish_started', job, { leaseId: job.packetId });
    stageCount.upload++;
    account();
    if (job.cancellationStage === 'publish') cancel(job, 'test-cancel');
    schedule(at + job.publish, () => {
      stageCount.upload--;
      emit('publish_settled', job);
      if (job.cancelled || job.generation !== generation) return finish(job, 'cancelled', job.reason ?? 'stale');
      if (job.deviceLoss) {
        job.deviceLoss = false;
        job.state = 'ready';
        emit('device_lost', job);
        emit('fallback', job, { reason: 'simulated-device-loss', backend: 'cpu-control' });
        return;
      }
      const gpuId = job.packetId + ':owned';
      const newOwnedBytes = owned.bytes + (owned.resources.has(gpuId) ? 0 : job.actual.gpu);
      if (!admission.transfer(job.id, { gpu: newOwnedBytes })) {
        return finish(job, 'rejected', 'scene-over-budget');
      }
      owned.acquire(job.id, gpuId, job.actual.gpu);
      account();
      releaseReady(job, 'transferred-to-scene');
      emit('reservation_released', job, { reason: 'transferred-to-scene' });
      account();
      finish(job, 'published', null);
      schedule(at + 20, () => {
        emit('owner_released', job, owned.release(job.id));
        admission.releaseOwned({ gpu: owned.bytes });
        account();
      });
    });
  }

  function pump() {
    for (let next; (next = admission.take(at));) {
      next.state = 'admitted';
      emit('admitted', next, { waitMs: at - next.at, reserved: next.estimate });
    }
    for (const job of jobs.values()) {
      if (job.state === 'admitted' && stageCount.fetch < (controlled ? limits.networkSlots : limits.maxActive)) fetch(job);
      if (job.state === 'fetched' && stageCount.compute < limits.compileSlots) compute(job);
      if (job.state === 'ready' && stageCount.upload < limits.uploadSlots) publish(job);
    }
  }

  if (fixture.switchAt !== undefined) schedule(fixture.switchAt, () => {
    generation++;
    emit('scene_changed', null);
    for (const job of jobs.values()) if (job.generation !== generation) cancel(job, 'stale');
  });

  for (const item of trace) schedule(item.at, () => {
    const job = { ...item, state: 'queued' };
    jobs.set(job.id, job);
    emit('offered', job, { type: job.type });
    const error = admission.add(job, at);
    if (error) return finish(job, 'rejected', error);
    if (job.cancellationStage === 'queued') cancel(job, 'test-cancel');
  });

  for (; pending.size; at++) {
    if (at > 60_000) throw new Error('Controlled replay did not drain');
    const due = pending.get(at);
    if (!due) continue;
    if (accountedNow > limits.totalBytes) overcommitDurationMs += at - lastAccountedAt;
    lastAccountedAt = at;
    pending.delete(at);
    due.forEach(run => run());
    pump();
    if (at >= burstEnd && recoveryAt === null && !admission.waiting.length) recoveryAt = at;
    account();
  }
  const state = { admission: admission.status(), ready: ready.status(), source: sources.status(), owned: owned.status(),
    stages: { ...stageCount }, scratch };
  return { events, state, peaks, recoveryMs: recoveryAt === null ? null : recoveryAt - burstEnd,
    overcommitSamples, overcommitDurationMs, transferredResources: transfers.size };
}

