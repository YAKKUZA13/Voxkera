import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { createGpuTimer } from '../../benchmark-support/gpu-timer.js';

type Frame = { start: number; intervalMs?: number; sceneMs: number };
type Input = { at: number; handledAt: number; renderedAt?: number };

export function createModelLoadProbe(scene: Scene, camera: ArcRotateCamera) {
  let previousFrame: number | undefined, frameStart = 0;
  let run: ReturnType<typeof observe> | undefined;
  scene.onBeforeRenderObservable.add(() => {
    frameStart = performance.now();
    run?.gpu.before();
  });
  scene.onAfterRenderObservable.add(() => {
    const now = performance.now();
    if (run) {
      run.frames.push({ start: frameStart, intervalMs: previousFrame === undefined ? undefined : frameStart - previousFrame,
        sceneMs: now - frameStart });
      run.gpu.after(frameStart);
      if (run.input && run.input.renderedAt === undefined) run.input.renderedAt = now;
    }
    previousFrame = frameStart;
  });
  function onInput(event: KeyboardEvent) {
    if (!run || run.input || !event.isTrusted || event.code !== 'KeyD') return;
    run.input = { at: event.timeStamp, handledAt: performance.now() };
    camera.alpha += .01;
  }
  window.addEventListener('keydown', onInput);
  scene.onDisposeObservable.addOnce(() => {
    window.removeEventListener('keydown', onInput);
    stop();
  });

  function observe() {
    const longTasks: { start: number; durationMs: number }[] = [];
    const collect = (entries: PerformanceEntry[]) => {
      for (const entry of entries) longTasks.push({ start: entry.startTime, durationMs: entry.duration });
    };
    const observer = typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')
      ? new PerformanceObserver(entries => collect(entries.getEntries())) : undefined;
    observer?.observe({ type: 'longtask' });
    return { alpha: camera.alpha, input: undefined as Input | undefined, frames: [] as Frame[],
      longTasks, observer, collect, gpu: createGpuTimer(scene.getEngine().getRenderingCanvas()) };
  }
  function stop() {
    if (!run) return;
    const observed = run;
    run = undefined;
    camera.alpha = observed.alpha;
    if (observed.observer) {
      observed.collect(observed.observer.takeRecords());
      observed.observer.disconnect();
    }
    observed.gpu.stop();
    return { input: observed.input, frames: observed.frames, longTasks: observed.longTasks,
      longTasksSupported: Boolean(observed.observer), gpu: observed.gpu.samples, gpuSupported: observed.gpu.supported,
      gpuDisjoint: observed.gpu.disjoint, gpuUnresolved: observed.gpu.unresolved };
  }
  return {
    start() { run = observe(); },
    async finish(signal?: AbortSignal) {
      const deadline = performance.now() + 2_000;
      // Keep several loaded frames so timer queries can resolve naturally.
      while (run && !signal?.aborted && (!run.input?.renderedAt || run.frames.length < 5) && performance.now() < deadline) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return stop();
    },
    stop,
  };
}
