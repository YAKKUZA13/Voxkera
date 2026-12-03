import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import type { Scene } from '@babylonjs/core/scene.js';

type Frame = { start: number; intervalMs?: number; sceneMs: number };
type Input = { at: number; handledAt: number; renderedAt?: number };
type TimerExtension = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };

function gpuTimers(scene: Scene) {
  const gl = scene.getEngine().getRenderingCanvas()?.getContext('webgl2');
  const ext = gl?.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null | undefined;
  const samples: { start: number; gpuMs: number }[] = [];
  if (!gl || !ext) return { before() {}, after() {}, stop() {}, samples, supported: false, disjoint: 0, unresolved: 0 };
  const pending: { start: number; query: WebGLQuery }[] = [];
  let active: WebGLQuery | null = null, disjoint = 0, unresolved = 0;
  function clear() {
    for (const { query } of pending.splice(0)) gl!.deleteQuery(query);
  }
  return {
    supported: true, samples,
    get disjoint() { return disjoint; },
    get unresolved() { return unresolved; },
    before() {
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { disjoint += pending.length; clear(); return; }
      while (pending.length && gl.getQueryParameter(pending[0]!.query, gl.QUERY_RESULT_AVAILABLE)) {
        const { start, query } = pending.shift()!;
        samples.push({ start, gpuMs: gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6 });
        gl.deleteQuery(query);
      }
      if (pending.length >= 8) return;
      active = gl.createQuery();
      if (active) gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
    },
    after(start: number) {
      if (!active) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push({ start, query: active });
      active = null;
    },
    stop() { unresolved = pending.length; clear(); },
  };
}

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
      longTasks, observer, collect, gpu: gpuTimers(scene) };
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
    async finish() {
      const deadline = performance.now() + 2_000;
      // Keep several loaded frames so timer queries can resolve naturally.
      while (run && (!run.input?.renderedAt || run.frames.length < 5) && performance.now() < deadline) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return stop();
    },
    stop,
  };
}
