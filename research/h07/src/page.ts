type Driver = Awaited<ReturnType<typeof import('./driver.js').open>>;
let driver: Driver;

async function open(cyclic: boolean) {
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('Expected cross-origin isolation');
  await import('@arv/threads/heap');
  const module = await import('./driver.js');
  driver = await module.open(cyclic);
  return driver.readyMs;
}

Object.assign(globalThis, {
  h07: {
    open,
    pulse: (round: number, count: number) => driver.pulse(round, count),
    snapshot: (round: number) => driver.snapshot(round),
    sweep: () => driver.sweep(),
    gates: () => driver.gates(),
    exhaustion: () => driver.exhaustion(),
    cleanup: () => driver.cleanup(),
    stop: () => driver.stop(),
  },
});
