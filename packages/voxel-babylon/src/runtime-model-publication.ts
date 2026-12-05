type Publication = { run(): void };

/** One scene's upload and instance creation steps share the same deadline. */
export function createRuntimePublication(frameBudgetMs: number) {
  const pending: Publication[] = [];
  let frame: number | undefined, task: ReturnType<typeof setTimeout> | undefined;
  let deadline = 0, frames = 0, steps = 0, overBudgetFrames = 0, overBudgetSteps = 0;
  let peakStepMs = 0, peakOverrunMs = 0;

  function run(work: () => void) {
    const start = performance.now();
    try { work(); } finally {
      const end = performance.now(), ms = end - start;
      steps++;
      peakStepMs = Math.max(peakStepMs, ms);
      if (ms > frameBudgetMs) overBudgetSteps++;
      if (end > deadline) {
        overBudgetFrames++;
        peakOverrunMs = Math.max(peakOverrunMs, end - deadline);
      }
    }
  }

  function schedule() {
    if (frame !== undefined || task !== undefined || !pending.length) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      task = setTimeout(() => {
        task = undefined;
        frames++;
        deadline = performance.now() + frameBudgetMs;
        do { pending.shift()?.run(); }
        while (pending.length && performance.now() < deadline);
        schedule();
      }, 0);
    });
  }

  function stopIfIdle() {
    if (pending.length) return;
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (task !== undefined) clearTimeout(task);
    frame = task = undefined;
  }

  return {
    submit(work: () => void, signal: AbortSignal): void | Promise<void> {
      signal.throwIfAborted();
      if (!pending.length && performance.now() < deadline) { run(work); return; }
      return new Promise<void>((resolve, reject) => {
        const job = { run() {
          signal.removeEventListener('abort', abort);
          try { signal.throwIfAborted(); run(work); resolve(); } catch (error) { reject(error); }
        } };
        const abort = () => {
          pending.splice(pending.indexOf(job), 1);
          stopIfIdle();
          reject(signal.reason);
        };
        pending.push(job);
        signal.addEventListener('abort', abort, { once: true });
        schedule();
      });
    },
    status() { return { frames, steps, overBudgetFrames, overBudgetSteps, peakStepMs, peakOverrunMs, queuedSteps: pending.length }; },
  };
}
