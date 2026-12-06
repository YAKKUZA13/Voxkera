export const policyIds = ['actual', 'count-only', 'byte-aware', 'multi-resource'];
const keys = ['source', 'scratch', 'packet', 'gpu'];
const encoder = new TextEncoder();
export const checkedBytes = value => {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Expected non-negative integer bytes');
  return value;
};

function vector(plan) {
  return Object.fromEntries(keys.map(key => [key, checkedBytes(plan[key] ?? 0)]));
}
function total(plan) {
  return keys.reduce((sum, key) => sum + plan[key], 0);
}

export class AdmissionQueue {
  constructor(policy, options) {
    this.policy = policy;
    this.options = options;
    this.waiting = [];
    this.active = new Map();
    this.usage = vector({});
    this.extra = vector({});
    this.peakWaiting = 0;
    this.waitingDescriptorBytes = 0;
    this.peakWaitingDescriptorBytes = 0;
    this.peakActive = 0;
    this.peakReserved = 0;
    this.accountingCalls = 0;
  }

  fits(plan, current = vector({}), extra = this.extra) {
    if (this.policy === 'count-only' || this.policy === 'actual') return true;
    const projected = Object.fromEntries(keys.map(key => [key, this.usage[key] + extra[key] + plan[key] - current[key]]));
    if (total(projected) > this.options.totalBytes) return false;
    return this.policy !== 'multi-resource' || keys.every(key => projected[key] <= this.options.byDomain[key]);
  }

  add(job, at) {
    this.accountingCalls++;
    const plan = vector(job.estimate);
    const weighted = this.policy === 'byte-aware' || this.policy === 'multi-resource';
    if (weighted && (total(plan) > this.options.totalBytes ||
      (this.policy === 'multi-resource' && keys.some(key => plan[key] > this.options.byDomain[key])))) {
      return 'oversized';
    }
    if (this.waiting.length >= this.options.maxWaiting) return 'queue-full';
    const descriptorBytes = encoder.encode(JSON.stringify({ id: job.id, generation: job.generation,
      required: job.required, priority: job.priority, sourceId: job.sourceId, at, plan })).byteLength;
    this.waiting.push({ job, at, plan, descriptorBytes });
    this.waitingDescriptorBytes += descriptorBytes;
    this.peakWaitingDescriptorBytes = Math.max(this.peakWaitingDescriptorBytes, this.waitingDescriptorBytes);
    this.peakWaiting = Math.max(this.peakWaiting, this.waiting.length);
    return null;
  }

  take(now, eligible = () => true) {
    this.accountingCalls++;
    if (this.active.size >= this.options.maxActive) return undefined;
    let selected = -1;
    let rank = -1;
    for (const [index, item] of this.waiting.entries()) {
      if (!eligible(item.job) || !this.fits(item.plan)) {
        if (this.policy !== 'multi-resource') return undefined;
        continue;
      }
      const precedence = item.job.priority === 'high' || now - item.at >= this.options.agingMs ? 1 : 0;
      if (this.policy !== 'multi-resource' || precedence > rank) {
        rank = precedence;
        selected = index;
      }
      if (this.policy !== 'multi-resource' || rank === 1) break;
    }
    if (selected < 0) return undefined;
    const [item] = this.waiting.splice(selected, 1);
    this.waitingDescriptorBytes -= item.descriptorBytes;
    if (this.active.has(item.job.id)) throw new Error('Duplicate admission ' + item.job.id);
    this.active.set(item.job.id, item.plan);
    this.bump(item.plan, 1);
    this.peakActive = Math.max(this.peakActive, this.active.size);
    return item.job;
  }

  adjust(id, actual) {
    this.accountingCalls++;
    const plan = vector(actual), old = this.active.get(id);
    if (!old) throw new Error('Reconcile without reservation ' + id);
    if (!this.fits(plan, old)) return false;
    this.bump(old, -1);
    this.bump(plan, 1);
    this.active.set(id, plan);
    return true;
  }

  transfer(id, sceneOwned) {
    this.accountingCalls++;
    const next = vector(sceneOwned), old = this.active.get(id);
    if (!old) throw new Error('Transfer without reservation ' + id);
    if (!this.fits(vector({}), old, next)) return false;
    this.release(id);
    this.extra = next;
    return true;
  }

  releaseOwned(actual) {
    const next = vector(actual);
    if (keys.some(key => next[key] > this.extra[key])) throw new Error('Growing scene usage requires an atomic transfer');
    this.extra = next;
  }

  release(id) {
    this.accountingCalls++;
    const plan = this.active.get(id);
    if (!plan) throw new Error('Duplicate release ' + id);
    this.active.delete(id);
    this.bump(plan, -1);
  }

  cancelWaiting(id) {
    this.accountingCalls++;
    const index = this.waiting.findIndex(item => item.job.id === id);
    if (index < 0) return undefined;
    const [item] = this.waiting.splice(index, 1);
    this.waitingDescriptorBytes -= item.descriptorBytes;
    return item.job;
  }

  bump(plan, sign) {
    for (const role of keys) {
      this.usage[role] += sign * plan[role];
      if (this.usage[role] < 0) throw new Error('Negative reservation');
    }
    this.peakReserved = Math.max(this.peakReserved, total(this.usage));
  }

  status() {
    return { waiting: this.waiting.length, active: this.active.size, usage: { ...this.usage },
      extra: { ...this.extra }, peakActive: this.peakActive, peakWaiting: this.peakWaiting,
      waitingDescriptorBytes: this.waitingDescriptorBytes, peakWaitingDescriptorBytes: this.peakWaitingDescriptorBytes,
      peakReserved: this.peakReserved, accountingCalls: this.accountingCalls };
  }
}

/** Holds a slot per reference and physical logical bytes once per lease ID. */
export class ReadyLeases {
  constructor(maxSlots, maxBytes) {
    this.maxSlots = maxSlots;
    this.maxBytes = maxBytes;
    this.holders = new Map();
    this.resources = new Map();
    this.bytes = 0;
    this.peakBytes = 0;
    this.peakSlots = 0;
  }

  acquire(jobId, leaseId, bytes) {
    bytes = checkedBytes(bytes);
    if (this.holders.has(jobId)) throw new Error('Duplicate ready job ' + jobId);
    const shared = this.resources.get(leaseId);
    if (shared && shared.bytes !== bytes) throw new Error('Inconsistent physical ready weight');
    const chargedBytes = shared ? 0 : bytes;
    if (this.holders.size >= this.maxSlots || this.bytes + chargedBytes > this.maxBytes) {
      return { accepted: false, chargedBytes };
    }
    const owner = shared ?? { bytes, references: 0 };
    owner.references++;
    this.resources.set(leaseId, owner);
    this.holders.set(jobId, leaseId);
    this.bytes += chargedBytes;
    this.peakBytes = Math.max(this.peakBytes, this.bytes);
    this.peakSlots = Math.max(this.peakSlots, this.holders.size);
    return { accepted: true, chargedBytes };
  }

  release(jobId) {
    const leaseId = this.holders.get(jobId);
    if (leaseId === undefined) throw new Error('Ready lease release without owner ' + jobId);
    this.holders.delete(jobId);
    const resource = this.resources.get(leaseId);
    if (--resource.references > 0) return { leaseId, freedBytes: 0 };
    this.bytes -= resource.bytes;
    this.resources.delete(leaseId);
    return { leaseId, freedBytes: resource.bytes };
  }

  status() {
    return { slots: this.holders.size, bytes: this.bytes, peakSlots: this.peakSlots, peakBytes: this.peakBytes };
  }
}


