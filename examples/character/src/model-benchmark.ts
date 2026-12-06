import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { collectRigMeshes, createCharacterAssetTemplate, createRuntimeModelPipeline, RuntimeModelQuotaError,
  type CharacterInstance, type CharacterTemplate, type CharacterVector } from '@voxkera/voxel-babylon';
import { readChatRecipe } from './chat-io.js';
import { modelFingerprint, modelGeometryStats } from './model-geometry-stats.js';
import { createModelLoadProbe } from './model-load-probe.js';
import type { ModelBatchObservation, ModelJobObservation } from '../../benchmark-support/model-diagnostics.js';
const templateTiming = Symbol.for('@voxkera/voxel-babylon/character-template-timing');
type TemplateTiming = { cloneMs: number; meshingMs: number; partitionMs: number; submitMs: number };

function firstReadyRender(scene: Scene, signal: AbortSignal) {
  return new Promise<number>((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      observer.remove();
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    };
    const observer = scene.onAfterRenderObservable.add(() => {
      if (!scene.isReady()) return;
      cleanup();
      resolve(performance.now());
    });
    const abort = () => { cleanup(); reject(signal.reason); };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('Model batch render readiness timeout'));
    }, 20_000);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function createModelBenchmark(scene: Scene, camera: ArcRotateCamera,
  observe?: (observation: ModelBatchObservation) => void) {
  new HemisphericLight('batch-fill', Vector3.Up(), scene);
  camera.alpha = Math.PI / 2;
  camera.beta = Math.PI / 2;
  camera.radius = 9;
  void scene.defaultMaterial;
  const probe = createModelLoadProbe(scene, camera);
  const runtimeMode = new URLSearchParams(location.search).get('runtime-model-pipeline');
  const workers = runtimeMode === 'worker-4' ? 4 : runtimeMode === 'worker-2' ? 2 : undefined;
  let pipeline = workers ? createRuntimeModelPipeline(scene, { workers }) : undefined;
  let running = false;
  const auditResources: (() => void)[] = [];
  function releaseAuditResources() {
    auditResources.splice(0).forEach(release => release());
    return resources();
  }
  scene.onDisposeObservable.addOnce(releaseAuditResources);
  const resources = () => ({
    meshes: scene.meshes.length, geometries: scene.geometries.length,
    materials: scene.materials.length, multiMaterials: scene.multiMaterials.length, nodes: scene.transformNodes.length,
  });

  async function identify(text: string) {
    const bytes = new TextEncoder().encode(text);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hash = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
    return { text, source: bytes, bytes: bytes.length, hash };
  }
  let sources: Awaited<ReturnType<typeof identify>>[] = [];

  function rigProof(actor: CharacterInstance, recipe: string) {
    const snapshot = () => ({ parts: [...actor.parts].map(([id, node]) =>
      [id, node.parent?.name, node.position.asArray(), node.rotation.asArray()]),
      sockets: [...actor.sockets].map(([id, node]) => [id, node.parent?.name, node.position.asArray()]) });
    const rest = snapshot();
    const clip = JSON.parse(recipe).clips?.[0]?.id;
    if (clip) actor.sampleClip(clip, .317);
    const pose = snapshot();
    actor.resetPose();
    return { metadata: actor.metadata, rest, pose };
  }

  return {
    timeOrigin: performance.timeOrigin,
    cameraPose: () => ({ alpha: camera.alpha, beta: camera.beta, radius: camera.radius }),
    releaseAuditResources,
    async setSources(texts: string[]) {
      if (running) throw new Error('A model batch is already running');
      if (workers && sources.length) {
        pipeline?.dispose();
        pipeline = createRuntimeModelPipeline(scene, { workers });
      }
      sources = await Promise.all(texts.map(identify));
    },
    async checkRuntimeQuotas(smallSource?: string) {
      const limits = { workers: 4, maxPreparedBytes: 600_000, maxModelBytes: 600_000,
        maxSourceBytes: 64_000, maxQueuedJobs: 1, frameBudgetMs: .1 } as const;
      const bounded = createRuntimeModelPipeline(scene, limits);
      const before = resources();
      const rejected = async (result: Promise<unknown>) => {
        try { await result; } catch (error) {
          if (error instanceof RuntimeModelQuotaError) return error.message;
          throw error;
        }
        throw new Error('Expected quota rejection');
      };
      try {
        const source = sources[0].source;
        const small = smallSource === undefined ? sources.at(-1)!.source : new TextEncoder().encode(smallSource);
        const rejectedModel = rejected(bounded.create(source));
        const accepted = bounded.create(small);
        const tooMany = await rejected(bounded.create(small));
        const prepared = await rejectedModel;
        const input = await rejected(bounded.create(new Uint8Array(limits.maxSourceBytes + 1)));
        const { template } = await accepted;
        const controller = new AbortController();
        const steps = bounded.status().publication.steps;
        try {
          const batch = bounded.instantiateBatch(template, Array.from({ length: 64 }, () => ({})), controller.signal);
          const settlement = Promise.allSettled([batch]);
          while (bounded.status().publication.steps === steps) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
          }
          const spawned = template.liveInstances;
          controller.abort();
          const [cancel] = await settlement;
          if (cancel.status !== 'rejected' || cancel.reason?.name !== 'AbortError' || template.liveInstances) {
            throw new Error('Cancelled batch did not release its partial instances');
          }
          return { limits, prepared, input, tooMany, spawned, status: bounded.status() };
        } finally { template.dispose(); }
      } finally {
        bounded.dispose();
        if (JSON.stringify(resources()) !== JSON.stringify(before)) throw new Error('Runtime quota test leaked resources');
      }
    },
    async cancelRuntime(disposeScene: boolean) {
      if (!pipeline) throw new Error('Runtime pipeline is disabled');
      const before = resources(), controller = new AbortController();
      const jobs = Promise.allSettled([...sources.slice(0, 8)].map(async source => {
        const { template } = await pipeline!.create(source.source, { signal: controller.signal });
        template.dispose();
      }));
      await new Promise(resolve => setTimeout(resolve, 0));
      const active = pipeline.status();
      if (disposeScene) scene.dispose(); else controller.abort();
      const settled = await jobs;
      return { before, after: resources(), active, settled: settled.map(item => item.status), state: pipeline.status(), disposed: scene.isDisposed };
    },
    async run(count: number, mode: 'shared' | 'unique', verify: boolean,
      inputPhase: 'start' | 'preparing' | 'publishing' | 'spawning' = 'start', externalSignal?: AbortSignal,
      audit?: { publicationDelayMs?: number; retainResource?: boolean }) {
      // Run the workload as an ordinary page task so the browser can observe long tasks.
      await new Promise(resolve => setTimeout(resolve, 0));
      const inputs = sources.slice(0, mode === 'shared' ? 1 : count);
      if (inputs.length !== (mode === 'shared' ? 1 : count)) throw new Error('Missing runtime benchmark sources');
      if (running) throw new Error('A model batch is already running');
      const baseline = resources();
      const previousRadius = camera.radius;
      if (count > 16) camera.radius = previousRadius * Math.ceil(Math.sqrt(count)) / 4;
      const templates: CharacterTemplate[] = [], instances: CharacterInstance[] = [];
      const controller = new AbortController();
      const signal = externalSignal ? AbortSignal.any([controller.signal, externalSignal]) : controller.signal;
      probe.start();
      running = true;
      const startedAt = performance.now();
      const sampledJobs: (ModelJobObservation | undefined)[] | undefined = observe ? [] : undefined;
      const pipelineAtStart = observe && pipeline?.status();
      let outcome: ModelBatchObservation['outcome'] = 'failed';
      let failure: string | undefined, acceptedAt: number | undefined, readyRenderAt: number | undefined;
      let load: ReturnType<typeof probe.stop>, observedInputPhase: string | undefined;
      let result, disposeStartedAt: number, disposedAt: number;
      try {
        signal.throwIfAborted();
        const driveInput = (window as Window & { __voxkeraDriveInput?: () => Promise<void> }).__voxkeraDriveInput;
        if (!driveInput && !observe) throw new Error('Model batch requires a trusted input driver');
        let observedPhase = 'start';
        const input = (async () => {
          if (!driveInput) return;
          if (pipeline && inputPhase !== 'start') {
            const deadline = performance.now() + 2_000;
            while (!signal.aborted && performance.now() < deadline) {
              const status = pipeline.status();
              if ((inputPhase === 'preparing' && status.preparing > 0) ||
                  (inputPhase === 'publishing' && status.preparedCount > 0) ||
                  (inputPhase === 'spawning' && status.spawning > 0)) { observedPhase = inputPhase; break; }
              await new Promise(resolve => setTimeout(resolve, 2));
            }
          }
          if (!signal.aborted) {
            observedInputPhase = observedPhase;
            await driveInput();
          }
        })();
        void input.catch(() => {});
        const columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns);
        const position = (index: number): CharacterVector => {
          const column = index % columns, row = Math.floor(index / columns);
          return [(column - (columns - 1) / 2) * 1.4, ((rows - 1) / 2 - row) * 1.25, 0];
        };
        const instantiate = (template: CharacterTemplate, index: number) => {
          const startedAt = performance.now();
          const actor = template.instantiate();
          instances[index] = actor;
          actor.root.position.set(...position(index));
          return performance.now() - startedAt;
        };
        const instanceTimes: number[] = [];
        let compiledAt: number, templatesReadyAt: number, jobs: object[];
        if (pipeline) {
          const runtime = pipeline;
          const prepare = async (source: typeof sources[number], index: number) => {
            const built = await runtime.create(source.source, { signal });
            templates[index] = built.template;
            const timing = built.timings;
            const sampled: ModelJobObservation | undefined = sampledJobs && (sampledJobs[index] = {
              model: built.id, compileMs: timing.compileMs, meshMs: timing.meshMs, packMs: timing.packMs,
              submitMs: timing.submitMs, templateWaitMs: timing.publishWaitMs, templateReadyAt: performance.now(),
              worker: timing,
            });
            const actors = mode === 'shared' ? count : 1;
            const first = mode === 'shared' ? 0 : index;
            if (audit?.publicationDelayMs) {
              await new Promise(resolve => setTimeout(resolve, audit.publicationDelayMs));
            }
            const spawned = await runtime.instantiateBatch(built.template,
              Array.from({ length: actors }, (_, actor) => ({ position: position(first + actor) })), signal);
            spawned.instances.forEach((instance, i) => { instances[first + i] = instance; instanceTimes[first + i] = spawned.instanceTimes[i]; });
            if (sampled) {
              sampled.spawnWaitMs = spawned.publishWaitMs;
              sampled.spawnCpuMs = spawned.instanceTimes.reduce((sum, value) => sum + value, 0);
              sampled.spawnReadyAt = performance.now();
            }
            built.timings.publishWaitMs += spawned.publishWaitMs;
            return { hash: source.hash, bytes: source.bytes, id: built.id, timing: built.timings };
          };
          jobs = [];
          // Keep the 64-item research fixture within the public pipeline's default queue.
          const width = inputs.length > 32 ? 16 : inputs.length;
          for (let start = 0; start < inputs.length; start += width) {
            const candidates = inputs.slice(start, start + width).map((source, i) => prepare(source, start + i));
            try { jobs.push(...await Promise.all(candidates)); }
            catch (error) { controller.abort(error); await Promise.allSettled(candidates); throw error; }
          }
          compiledAt = startedAt;
          templatesReadyAt = performance.now();
        } else {
          const compiled = inputs.map(source => {
            const startedAt = performance.now();
            const result = readChatRecipe(source.text);
            if (!result.ok) throw new Error(JSON.stringify(result.errors));
            const { id } = result.asset.recipe;
            return {
              asset: result.asset,
              trace: { hash: source.hash, bytes: source.bytes, id, ...result.asset.metrics, startedAt, compiledAt: performance.now() },
            };
          });
          compiledAt = performance.now();
          jobs = compiled.map(({ asset, trace }, index) => {
            let timing: TemplateTiming | undefined;
            scene.metadata ??= {};
            scene.metadata[templateTiming] = (sample: TemplateTiming) => { timing = sample; };
            const templateStartedAt = performance.now();
            try {
              templates.push(createCharacterAssetTemplate(scene, asset));
              if (!timing) throw new Error('Missing template timings');
              if (sampledJobs) sampledJobs[index] = {
                model: trace.id, compileMs: trace.compiledAt - trace.startedAt,
                compileStartedAt: trace.startedAt, compileEndedAt: trace.compiledAt, templateReadyAt: performance.now(),
                meshMs: timing.meshingMs, packMs: timing.partitionMs, cloneMs: timing.cloneMs, submitMs: timing.submitMs,
              };
              return { ...trace, templateStartedAt, templateCreatedAt: performance.now(), timing };
            } finally {
              delete scene.metadata[templateTiming];
            }
          });
          templatesReadyAt = performance.now();
          for (let index = 0; index < count; index++) {
            const templateIndex = mode === 'shared' ? 0 : index;
            instanceTimes[index] = instantiate(templates[templateIndex]!, index);
            const sampled = sampledJobs?.[templateIndex];
            if (sampled) {
              sampled.spawnCpuMs = (sampled.spawnCpuMs ?? 0) + instanceTimes[index];
              sampled.spawnReadyAt = performance.now();
            }
          }
        }
        acceptedAt = performance.now();
        readyRenderAt = await firstReadyRender(scene, signal);
        const modelMeshes = instances.map(actor => collectRigMeshes(actor.root));
        const renderProbe = (window as Window & { __m0Render?: { selectGeometry?: (buffers: unknown[]) => void } }).__m0Render;
        if (renderProbe?.selectGeometry) {
          const geometries = new Set(modelMeshes.flat().map(mesh => mesh.geometry!));
          renderProbe.selectGeometry([...geometries].flatMap(geometry => [geometry.getIndexBuffer()?.underlyingResource,
            ...geometry.getVerticesDataKinds().map(kind => geometry.getVertexBuffer(kind)?.getBuffer()?.underlyingResource)]));
        }
        const active = scene.getActiveMeshes();
        const visible = new Set(active.data.slice(0, active.length));
        await input;
        load = await probe.finish(signal);
        signal.throwIfAborted();
        const fingerprints = verify ? await Promise.all((mode === 'shared' ? modelMeshes.slice(0, 1) : modelMeshes).map(modelFingerprint)) : undefined;
        const rigs = verify ? inputs.map((source, index) => rigProof(instances[index], source.text)) : undefined;
        signal.throwIfAborted();
        result = {
          count, mode, startedAt, compiledAt, templatesReadyAt, acceptedAt, readyRenderAt, jobs, instanceTimes, rigs,
          runtime: pipeline?.status(), inputPhase, observedPhase, palettes: verify ? templates.map(template => template.paletteIds) : undefined,
          models: modelMeshes.map((meshes, index) => ({
            hash: inputs[mode === 'shared' ? 0 : index]!.hash, activeMeshes: meshes.filter(mesh => visible.has(mesh)).length,
            ...modelGeometryStats(meshes),
          })),
          output: modelGeometryStats(modelMeshes.flat()), resources: resources(),
          liveInstances: templates.map(template => template.liveInstances), baseline, load, fingerprints,
        };
        outcome = 'completed';
      } catch (error) {
        failure = error instanceof Error ? error.name : 'Error';
        outcome = failure === 'AbortError' || externalSignal?.aborted ? 'cancelled' : 'failed';
        throw error;
      } finally {
        controller.abort();
        load ??= probe.stop();
        camera.radius = previousRadius;
        disposeStartedAt = performance.now();
        if (audit?.retainResource && outcome === 'completed') {
          const instance = instances.shift()!, template = templates.shift()!;
          auditResources.push(() => { instance.dispose(); template.dispose(); });
        }
        instances.forEach(instance => instance.dispose());
        templates.forEach(template => template.dispose());
        disposedAt = performance.now();
        running = false;
        if (sampledJobs) observe?.({
          batch: mode, count, pipeline: workers ? `worker-${workers}` : 'sync', timeOrigin: performance.timeOrigin,
          outcome, failure, startedAt, acceptedAt, readyAt: readyRenderAt, settledAt: disposedAt,
          requestedInputPhase: inputPhase, observedInputPhase, load, jobs: sampledJobs,
          pipelineAtStart, pipelineAtSettlement: pipeline?.status(),
        });
      }
      return { ...result, disposeStartedAt, disposedAt, afterDisposal: resources(),
        remainingInstances: templates.reduce((total, template) => total + template.liveInstances, 0) };
    },
  };
}
