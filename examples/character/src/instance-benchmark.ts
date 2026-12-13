import { Camera } from '@babylonjs/core/Cameras/camera.js';
import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { createGpuTimer } from '../../benchmark-support/gpu-timer.js';
import { createInstanceLayout, type InstanceBackend, type PoseUpdates } from './instance-layout.js';
import { readChatRecipe } from './chat-io.js';

type GpuCounters = { drawCalls: number; instancedCalls: number; submittedInstances: number; submittedIndices: number;
  uploadBytes: number; residentBytes: number };
type Frame = GpuCounters & { intervalMs: number; sceneMs: number; start: number }
  & ReturnType<ReturnType<typeof createInstanceLayout>['pose']>;
type Input = { at: number; handledAt: number; finishedAt: number; renderedAt?: number; hit: boolean };
type InstrumentedWindow = Window & {
  __instanceGl: { reset(): void; read(): GpuCounters };
  __instanceInput: () => Promise<void>;
};

export function createInstanceBenchmark(scene: Scene, camera: ArcRotateCamera) {
  const engine = scene.getEngine();
  const canvas = engine.getRenderingCanvas()!;
  const host = window as unknown as InstrumentedWindow;
  new HemisphericLight('instances-sky', new Vector3(.3, 1, .7), scene);
  camera.detachControl();
  camera.alpha = Math.PI / 2; camera.beta = Math.PI / 2; camera.radius = 12;
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.minZ = .1; camera.maxZ = 40;
  const resources = () => ({ meshes: scene.meshes.length, geometries: scene.geometries.length,
    materials: scene.materials.length, multiMaterials: scene.multiMaterials.length, nodes: scene.transformNodes.length,
    glBytes: host.__instanceGl.read().residentBytes });
  let sceneLayout: ReturnType<typeof createInstanceLayout> | undefined;

  function clear() {
    sceneLayout?.dispose();
    sceneLayout = undefined;
    return resources();
  }
  const nextFrame = () => new Promise<number>(resolve => scene.onAfterRenderObservable.addOnce(() => resolve(performance.now())));
  async function frames(count: number) {
    for (let frame = 0; frame < count; frame++) await nextFrame();
  }

  return {
    clear,
    async run(source: string, count: number, mode: InstanceBackend, cropped: boolean, frameCount: number, verify: boolean,
      experiment?: { updates: PoseUpdates; workload: 'continuous' | 'sparse' | 'pan' | 'moving'; packed?: boolean;
        bounds?: 'corners' | 'affine' }) {
      clear();
      const baseline = resources();
      const result = readChatRecipe(source);
      if (!result.ok) throw new Error(JSON.stringify(result.errors));
      const columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns), spacing = 1.65;
      const positions = Array.from({ length: count }, (_, i) =>
        new Vector3((i % columns - (columns - 1) / 2) * spacing, ((rows - 1) / 2 - Math.floor(i / columns)) * spacing, 0));
      const aspect = engine.getRenderWidth() / engine.getRenderHeight();
      const halfHeight = Math.max(rows * spacing / 2, columns * spacing / (2 * aspect)) * (cropped ? .45 : 1);
      camera.orthoTop = halfHeight; camera.orthoBottom = -halfHeight;
      camera.orthoLeft = -halfHeight * aspect; camera.orthoRight = halfHeight * aspect;
      const target = new Vector3();
      const panExtent = (columns - 1) * spacing * .38;
      const pan = experiment?.workload === 'pan' || Boolean(cropped && experiment?.bounds);
      const sparse = experiment?.workload === 'sparse';
      const moving = experiment?.workload === 'moving';
      const updateView = (x: number) => {
        target.x = x;
        camera.setTarget(target, false, true, true);
      };
      const planes = () => Frustum.GetPlanes(camera.getViewMatrix().multiply(camera.getProjectionMatrix()));
      updateView(0);

      const started = performance.now();
      host.__instanceGl.reset();
      const layout = createInstanceLayout(scene, result.asset, mode, positions, count > 1, experiment?.updates,
        experiment?.packed, experiment?.bounds);
      sceneLayout = layout;
      layout.pose(null, { moving });
      const created = performance.now();
      const first = await nextFrame();
      const firstGpu = host.__instanceGl.read();
      if (!firstGpu.drawCalls) {
        for (let i = 0; i < 120 && !host.__instanceGl.read().drawCalls; i++) await nextFrame();
      }
      if (!host.__instanceGl.read().drawCalls) throw new Error('No geometry reached the framebuffer');
      const firstDrawMs = firstGpu.drawCalls ? first - started : performance.now() - started;
      await frames(10);
      const samples: Frame[] = [], inputs: Input[] = [], longTasks: { start: number; duration: number }[] = [];
      const collect = (entries: PerformanceEntry[]) => longTasks.push(...entries.map(entry => ({ start: entry.startTime, duration: entry.duration })));
      const longTaskProbe = typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes.includes('longtask')
        ? new PerformanceObserver(entries => collect(entries.getEntries())) : undefined;
      longTaskProbe?.observe({ type: 'longtask' });
      const gpu = createGpuTimer(canvas);
      const dispatched: Promise<void>[] = [];
      let frameStart = 0, lastStart = 0, intervalMs = 0;
      let pose: ReturnType<typeof layout.pose>;
      function onInput(event: KeyboardEvent) {
        if (!event.isTrusted || event.code !== 'KeyD') return;
        const handledAt = performance.now();
        const column = Math.max(0, Math.min(columns - 1, Math.round((columns - 1) / 2 + target.x / spacing)));
        const focused = pan ? Math.floor((rows - 1) / 2) * columns + column
          : cropped ? Math.floor(count / 2) + Math.floor(columns / 2) : 0;
        const hit = layout.pick(focused).some(Boolean);
        inputs.push({ at: event.timeStamp, handledAt, finishedAt: performance.now(), hit });
      }
      window.addEventListener('keydown', onInput);
      const beforeRender = scene.onBeforeRenderObservable.add(() => {
        if (samples.length >= frameCount) return;
        frameStart = performance.now();
        intervalMs = lastStart ? frameStart - lastStart : 0;
        lastStart = frameStart;
        host.__instanceGl.reset();
        gpu.before();
        if (pan) updateView(Math.sin(samples.length / frameCount * Math.PI * 2) * panExtent);
        pose = layout.pose(samples.length / 60, { moving, sparse, planes: experiment?.updates === 'visible' ? planes() : undefined });
        if ([1, Math.floor(frameCount / 3), Math.floor(frameCount * 2 / 3)].includes(samples.length)) {
          dispatched.push(host.__instanceInput());
        }
      });
      const afterRender = scene.onAfterRenderObservable.add(() => {
        const now = performance.now();
        for (const input of inputs) input.renderedAt ??= now;
        if (samples.length >= frameCount) return;
        gpu.after(frameStart);
        samples.push({ start: frameStart, intervalMs, ...pose, sceneMs: now - frameStart, ...host.__instanceGl.read() });
      });
      try {
        await frames(frameCount);
        await Promise.all(dispatched);
        await frames(2);
      } finally {
        beforeRender.remove(); afterRender.remove();
        window.removeEventListener('keydown', onInput);
        gpu.stop();
        if (longTaskProbe) { collect(longTaskProbe.takeRecords()); longTaskProbe.disconnect(); }
      }
      const correctness = [];
      if (verify && experiment) {
        const gl = canvas.getContext('webgl2');
        if (!gl) throw new Error('V13 pose readback requires WebGL2');
        let previous = new Set(layout.visibleActors(planes()));
        for (const [seconds, x] of [[.13, -panExtent], [.317, -panExtent], [.617, panExtent], [.617, panExtent], [.9, 0]]) {
          updateView(pan ? x : 0);
          const frustum = planes();
          const pose = layout.pose(seconds, { moving, sparse, planes: frustum });
          const visible = layout.visibleActors(frustum);
          const reentered = visible.filter(index => !previous.has(index));
          previous = new Set(visible);
          await nextFrame();
          const maxMatrixError = Math.max(...visible.map(index => layout.currentPoseError(seconds, index, sparse)));
          const stride = count >= 1000 ? Math.max(1, Math.floor(visible.length / 16)) : 1;
          const picks = visible.filter((_, i) => i % stride === 0).map(index => ({ index, rays: layout.pick(index) }));
          const gpuSlots = layout.verifyMatrices(gl);
          correctness.push({ seconds, x: target.x, visible, reentered, maxMatrixError, picks, gpuSlots, ...pose,
            png: canvas.toDataURL('image/png').split(',')[1] });
        }
      } else if (verify) for (const seconds of [null, .317, .617]) {
        const maxMatrixError = layout.poseError(seconds);
        await nextFrame();
        correctness.push({ seconds, maxMatrixError, picks: layout.pick(), png: canvas.toDataURL('image/png').split(',')[1] });
      }
      return { mode, count, cropped, baseline, firstDrawMs, setupMs: created - started, samples, inputs, longTasks,
        gpu: { supported: gpu.supported, samples: gpu.samples, disjoint: gpu.disjoint, unresolved: gpu.unresolved },
        stats: layout.stats(), live: resources(), correctness, proof: verify ? await layout.proof() : undefined };
    },
  };
}
