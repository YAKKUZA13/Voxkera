import type { createReplayTrace } from './replay-trace.js';

type Position = { x: number; z: number };
type Pending = { task: number; position: Position; handlerAt: number; applied: boolean };

export function createTimestepTrace(trace: ReturnType<typeof createReplayTrace>) {
  const pending: Pending[] = [];
  return {
    input(event: KeyboardEvent, position: Position) {
      if (!event.isTrusted || event.repeat || pending.length === 64) return;
      const task = trace.start('timestep-input', { code: event.code, eventAt: event.timeStamp });
      pending.push({ task, position: { x: position.x, z: position.z }, handlerAt: performance.now(), applied: false });
    },
    simulated(tick: number, tickWallMs: number) {
      for (const input of pending) {
        if (input.applied || tickWallMs < input.handlerAt) continue;
        trace.mark(input.task, 'input-simulated', { tick, tickWallMs });
        input.applied = true;
      }
    },
    presented(position: Position, tick: number, at: number) {
      for (let i = pending.length - 1; i >= 0; i--) {
        const input = pending[i]!;
        if (!input.applied || Math.hypot(position.x - input.position.x, position.z - input.position.z) <= .00001) continue;
        trace.mark(input.task, 'input-presented', { tick, x: position.x, z: position.z }, at);
        pending.splice(i, 1);
      }
    },
    reset() {
      for (const input of pending.splice(0)) trace.mark(input.task, 'cancelled');
    },
  };
}
