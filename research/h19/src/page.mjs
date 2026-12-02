import { beginLayout, inspectLayout } from './layout.mjs';
import { checkSnapshot, makeInput, modes, oracle } from './model.mjs';

let session;

globalThis.h19 = {
  async prepare(mode, count) {
    if (!modes.includes(mode) || session) throw new Error('Invalid H19 page mode or reused allocation page');
    if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('H19 requires an isolated page');
    const started = performance.now();
    if (mode === 'arv') await import('../runtime/threads/heap.js');
    const drivers = {
      objects: () => import('./objects.js'),
      typed: () => import('./typed.js'),
      structs: () => import('./structs.js'),
      arv: () => import('./arv.js'),
    };
    const driver = await drivers[mode]();
    const layoutState = await beginLayout(mode);
    const importAndSetupMs = performance.now() - started;
    const capacity = count + 1;
    const heapBefore = performance.memory?.usedJSHeapSize;
    const allocationStart = performance.now();
    const rows = driver.create(capacity);
    const allocationMs = performance.now() - allocationStart;
    const heapAfter = performance.memory?.usedJSHeapSize;
    const input = makeInput(capacity, { workload: 'position', seed: 42 });
    const initializationStart = performance.now();
    driver.reset(rows, input);
    const initializationMs = performance.now() - initializationStart;
    const layout = await inspectLayout(mode, layoutState, rows, capacity, input);
    const digest = checkSnapshot(driver.snapshot(rows), input);
    session = { capacity, driver, rows };
    return { capacity, importAndSetupMs, allocationMs, initializationMs, layout, digest,
      jsHeapDeltaBytes: heapBefore === undefined ? null : heapAfter - heapBefore,
      isolation: { crossOriginIsolated, sab: typeof SharedArrayBuffer, ua: navigator.userAgent } };
  },

  run(job) {
    if (!session || job.count >= session.capacity) throw new Error('H19 job exceeds fixture capacity');
    const { capacity, driver, rows } = session;
    const input = makeInput(capacity, job);
    const { expected, total } = oracle(input, job);
    driver.reset(rows, input);
    const compute = driver[job.workload];
    const started = performance.now();
    const value = compute(rows, job.count, job.passes, job.seed);
    const durationMs = performance.now() - started;
    if (value !== total) throw new Error(`Result sum ${value} instead of ${total}`);
    const digest = checkSnapshot(driver.snapshot(rows), expected);
    return { durationMs, value, digest, verifiedValues: expected.length };
  },
};
