import { SharedArray } from '@arv/threads';
import { run, start, stop } from '@arv/threads/browser';
import { drain, probe } from './heap-probe.mjs';
import {
  Slot, ROOT, churn, verifyHistory, keepRootCycle, clear,
  lifetimeGate, cycleGate, exhaustionGate, sweep,
} from './work.js';

export async function open(cyclic: boolean) {
  const started = performance.now();
  await start({ workers: 2 });
  const slots = new SharedArray(Slot, ROOT + 1);
  if (cyclic) keepRootCycle(slots);
  const readyMs = performance.now() - started;
  return {
    readyMs,
    pulse: async (round: number, count: number) => {
      const start = performance.now();
      const results = await Promise.all([
        run(churn, slots, 0, round, count, cyclic),
        run(churn, slots, 1, round, count, cyclic),
      ]);
      const [a, b] = results;
      return {
        entries: a.entries + b.entries,
        payloadBytes: a.payloadBytes + b.payloadBytes,
        kernelMs: Math.max(a.kernelMs, b.kernelMs),
        roundTripMs: performance.now() - start,
      };
    },
    snapshot: (round: number) => ({
      stats: probe(),
      checkedRoots: verifyHistory(slots, round, cyclic),
    }),
    sweep,
    gates: async () => {
      const first = await run(lifetimeGate, false);
      if (first !== 2468) throw new Error('Normal lifetime gate failed');
      drain();
      const baseline = probe();
      let exceptions = 0;
      for (let i = 0; i < 16; i++) {
        try {
          await run(lifetimeGate, true);
        } catch (error) {
          if (!String(error).includes('H07 expected exception')) throw error;
          exceptions++;
        }
        if (await run(lifetimeGate, false) !== 2468) throw new Error('Early return changed retained value');
      }
      drain();
      const afterExceptions = probe();
      cycleGate(slots);
      drain();
      const cyclesBefore = probe();
      const cycleSweep = sweep();
      if (cycleSweep.blocks !== 6) throw new Error(`Expected six unrooted blocks, got ${cycleSweep.blocks}`);
      drain();
      const cyclesAfter = probe();
      const rooted = verifyHistory(slots, 0, cyclic);
      if (exceptions !== 16 || rooted !== 0) throw new Error('Lifetime gate did not execute the full schedule');
      return { exceptions, baseline, afterExceptions, cyclesBefore, cycleSweep, cyclesAfter, retainedCycleVerified: true };
    },
    exhaustion: () => {
      const before = probe();
      const result = exhaustionGate();
      drain();
      return { before, result, after: probe() };
    },
    cleanup: () => {
      const before = probe();
      clear(slots);
      drain();
      const collection = sweep();
      drain();
      return { before, collection, after: probe() };
    },
    stop,
  };
}
