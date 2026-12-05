import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation.js';
import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { createGpuTimer } from '../../benchmark-support/gpu-timer.js';

type Frame = { start: number; cpuMs: number; intervalMs?: number; uploadBytes: number; drawCalls: number; activeMeshesMs?: number };
type Input = { at: number; handledAt: number; renderedAt?: number; frameStart?: number };

export function createTerrainDiagnostics(scene: Scene, camera: ArcRotateCamera, measureVisibility = false) {
  const instrument = new SceneInstrumentation(scene);
  instrument.captureActiveMeshesEvaluationTime = measureVisibility;
  const gpu = createGpuTimer(scene.getEngine().getRenderingCanvas());
  let frames: Frame[] = [], uploadBytes = 0, recording = true;
  let input: Input | undefined;
  let longTasks: { start: number; durationMs: number }[] = [];
  const collect = (entries: PerformanceEntry[]) => {
    for (const entry of entries) longTasks.push({ start: entry.startTime, durationMs: entry.duration });
  };
  const observer = typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')
    ? new PerformanceObserver(entries => collect(entries.getEntries())) : undefined;
  observer?.observe({ type: 'longtask' });
  function onInput(event: KeyboardEvent) {
    if (!input || input.handledAt !== -1 || !event.isTrusted || event.code !== 'KeyD') return;
    input.at = event.timeStamp;
    input.handledAt = performance.now();
    camera.alpha += .02;
  }
  window.addEventListener('keydown', onInput);
  scene.onDisposeObservable.addOnce(() => {
    window.removeEventListener('keydown', onInput);
    observer?.disconnect();
    gpu.stop();
    instrument.dispose();
  });
  return {
    beforeFrame() { gpu.before(recording); },
    afterFrame(start: number, end: number, intervalMs: number | undefined) {
      gpu.after(start);
      if (!recording) return;
      frames.push({ start, cpuMs: end - start, intervalMs, uploadBytes, drawCalls: instrument.drawCallsCounter.current,
        ...(measureVisibility && { activeMeshesMs: instrument.activeMeshesEvaluationTimeCounter.current }) });
      uploadBytes = 0;
      if (input && input.handledAt !== -1 && input.renderedAt === undefined) {
        input.frameStart = start;
        input.renderedAt = end;
      }
    },
    submitted(bytes: number) { uploadBytes += bytes; },
    armInput() { input = { at: -1, handledAt: -1 }; },
    readInput() { return input?.renderedAt !== undefined ? { ...input } : undefined; },
    pause() { recording = false; },
    resume() { recording = true; },
    drain() {
      if (observer) collect(observer.takeRecords());
      const batch = { frames, gpu: gpu.samples.splice(0), gpuSupported: gpu.supported, gpuDisjoint: gpu.disjoint,
        gpuUnresolved: gpu.unresolved, gpuSaturated: gpu.saturated, longTasks, longTasksSupported: Boolean(observer) };
      frames = [];
      longTasks = [];
      return batch;
    },
    finish() { gpu.stop(); },
  };
}
