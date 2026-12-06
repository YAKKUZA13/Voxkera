export const readyStage = 'instance-spawn';
const encoder = new TextEncoder();
const identity = job => job.generation + ':' + job.id;
const settleStates = new Set(['published', 'cancelled', 'failed', 'rejected']);

export const packetBytes = packet => packet.geometryBytes + packet.metadataBytes;
export const descriptorBytes = descriptor => encoder.encode(JSON.stringify(descriptor)).byteLength;

export function createReadyLedger({ readyCount, readyBytes }, now, emit) {
  const ready = new Map(), leases = new Map(), terminal = new Map();
  let bytes = 0, peakBytes = 0, peakCount = 0, generation = 1;
  const event = (kind, job, reason = null) =>
    emit([kind, job.id, job.generation, job.leaseId, job.bytes, now(), reason]);

  function finish(job, state, reason = null) {
    if (!settleStates.has(state) || terminal.has(identity(job))) throw new Error('Invalid terminal transition: ' + job.id);
    const held = ready.get(identity(job));
    if (state === 'published' && job.generation !== generation) throw new Error('Stale generation cannot publish');
    if (state === 'published' && !held?.started) throw new Error('Publishing requires an active ready item');
    if (held) {
      ready.delete(identity(job));
      const lease = leases.get(job.leaseId);
      if (--lease.refs === 0) {
        bytes -= lease.bytes;
        leases.delete(job.leaseId);
      }
    }
    terminal.set(identity(job), state);
    event(state, job, reason);
    if (held && state !== 'published') event('lease_released', job, reason);
  }

  return {
    accept(job) {
      if (!Number.isSafeInteger(job.bytes) || job.bytes < 0) throw new RangeError('Invalid ready byte charge');
      if (ready.has(identity(job)) || terminal.has(identity(job))) return 'duplicate';
      if (job.generation !== generation) {
        event('ready_rejected', job, 'stale');
        finish(job, 'cancelled', 'stale');
        return 'stale';
      }
      const lease = leases.get(job.leaseId);
      if (lease && lease.bytes !== job.bytes) throw new Error('A shared lease changed byte size');
      const charge = lease ? 0 : job.bytes;
      if (charge > readyBytes) {
        event('ready_rejected', job, 'oversized');
        finish(job, 'rejected', 'oversized');
        return 'oversized';
      }
      if (ready.size >= readyCount || charge + bytes > readyBytes) return 'backpressure';
      if (lease) lease.refs++;
      else leases.set(job.leaseId, { bytes: job.bytes, refs: 1 });
      ready.set(identity(job), { started: false });
      bytes += charge;
      peakCount = Math.max(peakCount, ready.size);
      peakBytes = Math.max(peakBytes, bytes);
      event('ready_accepted', job);
      return 'accepted';
    },
    start(job) {
      const record = ready.get(identity(job));
      if (!record || record.started || job.generation !== generation) throw new Error('Stale, repeated or unadmitted job starting');
      record.started = true;
      event('publish_started', job);
    },
    finish,
    newGeneration() { generation++; },
    get generation() { return generation; },
    hasTerminal: job => terminal.has(identity(job)),
    get terminalCount() { return terminal.size; },
    stats: () => ({ bytes, count: ready.size, peakBytes, peakCount }),
  };
}

export function createSpawnPolicy(name, now) {
  const queue = [];
  const modelCosts = new Map();
  const immediate = name === 'immediate';
  const prioritized = name.startsWith('priority');
  const fixed = name.startsWith('fixed') ? Number(name.split('-')[1]) : Infinity;
  const timeMs = name.startsWith('time') || prioritized ? Number(name.split('-')[1]) : Infinity;

  function choose(at) {
    if (!prioritized) return 0;
    let selected = 0, score = -Infinity;
    for (const [index, job] of queue.entries()) {
      const current = job.priority + Math.floor((at - job.readyAt) / 150);
      if (current > score) { selected = index; score = current; }
    }
    return selected;
  }

  return {
    push: job => queue.push(job),
    consume(renderMs, publish) {
      const start = now();
      const budget = Math.max(0, timeMs - renderMs);
      let steps = 0;
      while (queue.length && steps < fixed) {
        const current = now();
        const index = choose(current);
        const job = queue[index];
        const estimated = prioritized ? modelCosts.get(job.templateKey) ?? 0 : 0;
        if (steps && current - start + estimated >= budget) break;
        queue.splice(index, 1);
        publish(job);
        const elapsed = now() - current;
        if (prioritized) modelCosts.set(job.templateKey, (modelCosts.get(job.templateKey) ?? elapsed) * .75 + elapsed * .25);
        steps++;
      }
      return { steps, budgetMs: Number.isFinite(budget) ? budget : null, cpuMs: now() - start };
    },
    takePending: () => queue.splice(0),
    get immediate() { return immediate; },
    get length() { return queue.length; },
  };
}
