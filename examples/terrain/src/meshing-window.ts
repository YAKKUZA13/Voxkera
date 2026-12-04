export type MeshPriority = 'visible-edit' | 'visible' | 'prefetch' | 'background';
const priorities: Record<MeshPriority, number> = { 'visible-edit': 0, visible: 1, prefetch: 2, background: 3 };

export const MAX_RESIDENT_PACKETS = 128 * 1024 * 1024;
export const AGING_MS = 50;
export class SupersededMesh extends Error {
  constructor() { super('Terrain mesh input was superseded'); }
}

export type WindowPlan = { inputBytes: number; outputBytes: number; priority: () => MeshPriority };
export type QueueSample = { enqueuedAt: number; pendingChunks: number; pendingBytes: number };
type WindowLimits = { jobs: number; inputBytes: number; outputBytes: number };
export type WindowStats = { peakJobs: number; peakInputBytes: number; peakReservedOutputBytes: number };

/** Pending entries contain only plans. Halo and packet budgets are reserved before run opens one. */
export async function runMeshingWindow<Plan extends WindowPlan, Result>(plans: readonly Plan[], limits: WindowLimits,
  run: (plan: Plan, queue: QueueSample) => Promise<Result>, stats: WindowStats, signal?: AbortSignal, now = performance.now.bind(performance)) {
  signal?.throwIfAborted();
  for (const plan of plans) {
    if (plan.inputBytes > limits.inputBytes || plan.outputBytes > limits.outputBytes || limits.jobs < 1) {
      throw new RangeError('Terrain job exceeds its admission window');
    }
  }
  const enqueuedAt = now();
  const pending = plans.map((plan, index) => ({ plan, index }));
  const results: Result[] = Array(plans.length);
  const active = new Set<Promise<void>>();
  let inputBytes = 0, outputBytes = 0, failed = false, fault: unknown;
  let queuedBytes = plans.reduce((sum, plan) => sum + plan.inputBytes, 0);

  while (pending.length || active.size) {
    while (!failed && !signal?.aborted && pending.length && active.size < limits.jobs) {
      const age = Math.floor((now() - enqueuedAt) / AGING_MS);
      let head = -1, headRank = Infinity, available = -1, availableRank = Infinity;
      for (let i = 0; i < pending.length; i++) {
        const { plan } = pending[i];
        const rank = Math.max(0, priorities[plan.priority()] - age);
        if (rank < headRank) { head = i; headRank = rank; }
        const fits = inputBytes + plan.inputBytes <= limits.inputBytes && outputBytes + plan.outputBytes <= limits.outputBytes;
        if (fits && rank < availableRank) { available = i; availableRank = rank; }
      }
      // An aged head reserves the next opening instead of losing every byte-budget race.
      if (available < 0 || (age >= priorities.background && available !== head)) break;
      const { plan, index } = pending.splice(available, 1)[0];
      const queue = { enqueuedAt, pendingChunks: pending.length + 1, pendingBytes: queuedBytes };
      queuedBytes -= plan.inputBytes;
      inputBytes += plan.inputBytes;
      outputBytes += plan.outputBytes;
      const job = Promise.resolve().then(() => {
        signal?.throwIfAborted();
        return run(plan, queue);
      }).then(result => { results[index] = result; }, error => {
        if (!failed) { failed = true; fault = error; }
      }).finally(() => {
        active.delete(job);
        inputBytes -= plan.inputBytes;
        outputBytes -= plan.outputBytes;
      });
      active.add(job);
      stats.peakJobs = Math.max(stats.peakJobs, active.size);
      stats.peakInputBytes = Math.max(stats.peakInputBytes, inputBytes);
      stats.peakReservedOutputBytes = Math.max(stats.peakReservedOutputBytes, outputBytes);
    }
    if (!active.size) break;
    await Promise.race(active);
  }
  signal?.throwIfAborted();
  if (failed) throw fault;
  return results;
}
