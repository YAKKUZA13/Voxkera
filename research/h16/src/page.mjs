import { Scheduler } from './scheduler.mjs';
import { BENCH_LENGTH, CANCEL_LENGTH, SEED, expected } from './contract.mjs';

let backend;
let scheduler;
let openBackend;
let beginChannel;

function verify(condition, error) {
  if (!condition) throw new Error(error);
}

async function until(test, name) {
  const end = performance.now() + 2000;
  while (!test()) {
    if (performance.now() > end) throw new Error(`Timed out at ${name}`);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

async function open(mode) {
  verify(crossOriginIsolated, 'Expected cross-origin isolation');
  if (mode === 'arv') {
    await import('../runtime/heap.js');
    const stock = await import('../runtime/browser.js');
    const arv = await import('./arv.js');
    openBackend = arv.openArv;
    beginChannel = arv.beginChannel;
    verify(JSON.stringify(Object.keys(stock).sort()) === '["run","start","stop"]', 'Pinned stock API changed');
  } else {
    openBackend = (await import('./native.mjs')).openNative;
    beginChannel = () => backend.beginChannel();
  }
  backend = await openBackend();
  scheduler = new Scheduler(backend);
  return { stockApi: mode === 'arv' ? ['run', 'start', 'stop'] : ['postMessage', 'terminate'] };
}

const spec = (pause = -1) => ({ length: 1024, stride: 32, seed: SEED, pause });

async function gate(name) {
  const before = scheduler.snapshot;
  let evidence;
  if (name === 'before-submit') {
    const controller = new AbortController();
    controller.abort();
    const job = scheduler.submit(spec(), { signal: controller.signal });
    evidence = { job: await job.completion, duplicate: job.cancel() };
    verify(evidence.job.status === 'cancelled' && !evidence.job.dispatched && !evidence.duplicate, name);
  } else if (name === 'queued') {
    const lead = scheduler.submit(spec(0));
    await until(lead.paused, 'queue holder');
    const queued = scheduler.submit(spec());
    verify(scheduler.snapshot.queued === 1 && !queued.entered(), 'Job was not queued');
    const accepted = queued.cancel();
    const result = await queued.completion;
    const duplicate = queued.cancel();
    lead.cancel();
    const leader = await lead.completion;
    evidence = { job: result, accepted, duplicate, leader };
    verify(accepted && !duplicate && !result.dispatched && result.status === 'cancelled' &&
      leader.status === 'cancelled' && leader.done === 0, name);
  } else if (name === 'running') {
    const job = scheduler.submit(spec(128));
    await until(job.paused, 'running checkpoint');
    const accepted = job.cancel();
    const duplicate = job.cancel();
    const result = await job.completion;
    evidence = { job: result, accepted, duplicate };
    verify(accepted && !duplicate && result.status === 'cancelled' && result.done === 128 &&
      result.atRequest === 128 && result.value === expected(128, SEED), name);
  } else if (name === 'before-publish') {
    const job = scheduler.submit(spec(), { holdPublication: true });
    await until(job.resultReady, 'pre-publication result');
    const accepted = job.cancel();
    const result = await job.completion;
    evidence = { job: result, accepted };
    verify(accepted && result.status === 'cancelled' && result.done === 1024 &&
      result.atRequest === 1024 && result.value === expected(1024, SEED), name);
  } else if (name === 'generation') {
    const old = scheduler.submit(spec(), { holdPublication: true });
    await until(old.resultReady, 'old generation result');
    const generation = scheduler.advance();
    const fresh = scheduler.submit({ ...spec(), seed: SEED + 1 });
    const [stale, current] = await Promise.all([old.completion, fresh.completion]);
    evidence = { stale, current, generation };
    verify(stale.status === 'stale' && stale.generation < generation && stale.done === 1024 &&
      current.status === 'published' && current.generation === generation &&
      current.value === expected(1024, SEED + 1), name);
  } else if (name === 'close') {
    const running = scheduler.submit(spec(128));
    await until(running.paused, 'running on close');
    const queued = scheduler.submit(spec());
    const closing = scheduler.close();
    const duplicate = closing === scheduler.close();
    const post = scheduler.submit(spec());
    const [active, pending, after] = await Promise.all([running.completion, queued.completion, post.completion]);
    await closing;
    evidence = { active, pending, after, duplicate };
    verify(duplicate && active.status === 'closed' && active.done === 128 &&
      pending.status === 'closed' && !pending.dispatched && after.status === 'closed' && !after.dispatched, name);
  } else if (name === 'hard-stop') {
    const held = beginChannel();
    const pending = held.waitingResult.then(value => ({ value }), error => ({ error: String(error) }));
    await until(held.entered, 'stock waiting task');
    const stopStarted = performance.now();
    backend.close();
    const stopped = await pending;
    const stopAckMs = performance.now() - stopStarted;
    verify(typeof stopped.error === 'string' && held.progressed() === 0, 'Pending task survived pool stop');
    const begin = performance.now();
    backend = await openBackend();
    const restartMs = performance.now() - begin;
    scheduler = new Scheduler(backend);
    const recovery = beginChannel();
    await until(recovery.entered, 'replacement waiting task');
    await recovery.send(41);
    const value = await recovery.waitingResult;
    const oldProgress = held.progressed();
    verify(value.open && value.value === 41 && recovery.progressed() === 1 && oldProgress === 0, name);
    evidence = { stopped, oldProgress, value, stopAckMs, restartMs };
  } else if (name === 'channel') {
    const held = beginChannel();
    await until(held.entered, 'receive started');
    held.close();
    const value = await held.waitingResult;
    evidence = { value, progress: held.progressed() };
    verify(!value.open && value.value === null && evidence.progress === 1, name);
  } else throw new Error('Unknown gate');
  const after = scheduler.snapshot;
  verify(after.active === 0 && after.queued === 0, 'Resource leak in scheduler');
  if (name !== 'hard-stop') {
    verify(after.published - before.published === (name === 'generation' ? 1 : 0), 'Unexpected publication');
  }
  return { before, after, evidence };
}

async function checkpoint(stride, samples, warmup) {
  const rows = [];
  for (let index = 0; index < samples + warmup; index++) {
    const value = await scheduler.submit({ length: BENCH_LENGTH, stride, seed: SEED }).completion;
    verify(value.status === 'published' && value.done === BENCH_LENGTH && value.value === expected(BENCH_LENGTH, SEED),
      'Completed output does not match affine oracle');
    verify(value.checks === (stride ? Math.ceil(BENCH_LENGTH / stride) + 1 : 0), 'Unexpected checkpoint count');
    if (index >= warmup) rows.push(value);
  }
  return rows;
}

async function runningCancel(stride, samples, warmup) {
  const rows = [];
  for (let index = 0; index < samples + warmup; index++) {
    const handle = scheduler.submit({ length: CANCEL_LENGTH, stride, seed: SEED });
    await until(() => handle.progress() > 0 || handle.resultReady(), 'timed workload started');
    const requested = handle.cancel();
    const value = await handle.completion;
    const late = !requested || value.atRequest === CANCEL_LENGTH;
    verify(value.value === expected(value.done, SEED), 'Cancelled prefix differs from affine oracle');
    if (!late) {
      const overrun = value.done - value.atRequest;
      verify(value.status === 'cancelled' && value.dispatched && value.atRequest >= stride &&
        overrun >= 0 && overrun <= stride && value.ackMs >= 0, 'Cancellation checkpoint exceeded');
    }
    if (index >= warmup) rows.push({ late, ...value });
  }
  return rows;
}

Object.assign(globalThis, { h16: {
  open, gate, checkpoint, runningCancel, resources: () => ({ scheduler: scheduler.snapshot, backend: backend.heap() }),
  close: () => scheduler.close(),
} });
