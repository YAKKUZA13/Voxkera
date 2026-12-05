import { ENTERED, PAUSED, PROGRESS, PROGRESS_MASK } from './work.js';

function deferred() {
  let resolve;
  const promise = new Promise(settle => { resolve = settle; });
  return { promise, resolve };
}

export class Scheduler {
  #backend;
  #active;
  #queue = [];
  #generation = 0;
  #closing;
  #closed = false;
  #published = 0;
  #last = null;

  constructor(backend) {
    this.#backend = backend;
  }

  get snapshot() {
    return {
      active: Number(Boolean(this.#active)), queued: this.#queue.length, generation: this.#generation,
      published: this.#published, last: this.#last, closed: this.#closed,
    };
  }

  submit(spec, { signal, holdPublication = false } = {}) {
    const completion = deferred();
    const gate = holdPublication ? deferred() : null;
    const job = {
      spec, signal, gate, generation: this.#generation, enqueued: performance.now(), completion,
      state: null, sent: null, resultReady: false, outcome: null, cause: null, requestedAt: null, atRequest: null,
    };
    const cancel = () => this.#cancel(job, 'cancelled');
    const handle = {
      completion: completion.promise,
      cancel,
      entered: () => (job.state?.load(ENTERED) ?? 0) === 1,
      paused: () => (job.state?.load(PAUSED) ?? 0) === 1,
      progress: () => (job.state?.load(PROGRESS) ?? 0) & PROGRESS_MASK,
      resultReady: () => job.resultReady,
      releasePublication: () => gate?.resolve(),
    };
    if (this.#closed || signal?.aborted) {
      this.#finish(job, this.#closed ? 'closed' : 'cancelled');
    } else {
      job.onAbort = cancel;
      signal?.addEventListener('abort', cancel, { once: true });
      this.#queue.push(job);
      this.#pump();
    }
    return handle;
  }

  advance() {
    this.#generation++;
    for (const job of this.#queue.slice()) this.#cancel(job, 'stale');
    if (this.#active) this.#cancel(this.#active, 'stale');
    return this.#generation;
  }

  close() {
    if (this.#closing) return this.#closing;
    this.#closed = true;
    const current = this.#active;
    for (const job of this.#queue.slice()) this.#cancel(job, 'closed');
    if (current) this.#cancel(current, 'closed');
    this.#closing = Promise.resolve(current?.completion.promise).then(() => this.#backend.close());
    return this.#closing;
  }

  #cancel(job, cause) {
    if (job.outcome || job.cause) return false;
    job.cause = cause;
    job.requestedAt = performance.now();
    job.atRequest = job.state?.request() ?? 0;
    job.gate?.resolve();
    if (job.spec.pause >= 0) job.state?.release();
    if (job !== this.#active) {
      const index = this.#queue.indexOf(job);
      if (index >= 0) this.#queue.splice(index, 1);
      this.#finish(job, cause);
    }
    return true;
  }

  #pump() {
    if (this.#active || this.#closed || !this.#queue.length) return;
    const job = this.#queue.shift();
    this.#active = job;
    this.#execute(job).catch(error => {
      this.#active = null;
      this.#finish(job, 'failed', null, String(error));
      this.#pump();
    });
  }

  async #execute(job) {
    job.state = this.#backend.create();
    const { length, stride, seed, pause = -1 } = job.spec;
    job.sent = performance.now();
    const result = await job.state.run(length, stride, seed, pause);
    job.resultReady = true;
    if (job.gate) await job.gate.promise;
    let status = job.cause;
    if (!status && (job.generation !== this.#generation || this.#closed)) status = 'stale';
    if (!status) {
      status = 'published';
      this.#published++;
      this.#last = { generation: job.generation, value: result.value };
    }
    this.#active = null;
    this.#finish(job, status, result);
    this.#pump();
  }

  #finish(job, status, result = null, error = null) {
    const now = performance.now();
    if (job.onAbort) job.signal?.removeEventListener('abort', job.onAbort);
    const outcome = {
      status, generation: job.generation, dispatched: job.sent !== null, done: result?.done ?? 0,
      value: result?.value ?? null, checks: result?.checks ?? 0, kernelMs: result?.kernelMs ?? null,
      elapsedMs: now - job.enqueued, dispatchMs: job.sent === null ? null : now - job.sent,
      atRequest: job.atRequest, ackMs: job.requestedAt === null ? null : now - job.requestedAt, error,
    };
    job.state = null;
    job.outcome = outcome;
    job.completion.resolve(outcome);
  }
}
