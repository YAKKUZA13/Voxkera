type Fields = Record<string, string | number | boolean>;
type TraceEvent = Fields & { phase: string; at: number; task: number };

export function createReplayTrace() {
  const capacity = 16_384;
  let events: TraceEvent[] = [], dropped = 0, nextTask = 0, previousFrame: number | undefined;
  const mark = (task: number | undefined, phase: string, fields: Fields = {}, at = performance.now()) => {
    if (task === undefined) return;
    if (events.length < capacity) events.push({ ...fields, task, phase, at });
    else dropped++;
  };
  const supportsLongTasks = typeof PerformanceObserver === 'function' &&
    PerformanceObserver.supportedEntryTypes?.includes('longtask');
  const recordLongTasks = (entries: PerformanceEntry[]) => {
    for (const entry of entries) mark(0, 'long-task', { durationMs: entry.duration }, entry.startTime);
  };
  const observer = supportsLongTasks ? new PerformanceObserver(list => recordLongTasks(list.getEntries())) : undefined;
  observer?.observe({ type: 'longtask', buffered: true });

  return {
    start(operation: string, fields: Fields = {}) {
      const task = ++nextTask;
      mark(task, 'start', { ...fields, operation });
      return task;
    },
    mark,
    frame(start: number) {
      const end = performance.now();
      mark(0, 'frame', {
        durationMs: end - start,
        ...(previousFrame === undefined ? {} : { intervalMs: start - previousFrame }),
      }, end);
      previousFrame = start;
      return end;
    },
    drain() {
      const batch = { events, dropped, timeOrigin: performance.timeOrigin, longTasksSupported: Boolean(supportsLongTasks) };
      events = [];
      dropped = 0;
      return batch;
    },
    stop() {
      if (!observer) return;
      recordLongTasks(observer.takeRecords());
      observer.disconnect();
    },
  };
}
