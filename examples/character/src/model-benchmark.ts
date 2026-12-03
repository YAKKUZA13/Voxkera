import type { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { collectRigMeshes, createCharacterAssetTemplate, type CharacterInstance, type CharacterTemplate } from '@voxkera/voxel-babylon';
import { readChatRecipe } from './chat-io.js';
import { modelFingerprint, modelGeometryStats } from './model-geometry-stats.js';
import { createModelLoadProbe } from './model-load-probe.js';
const templateTiming = Symbol.for('@voxkera/voxel-babylon/character-template-timing');
type TemplateTiming = { cloneMs: number; meshingMs: number; partitionMs: number; submitMs: number };

function firstReadyRender(scene: Scene) {
  return new Promise<number>((resolve, reject) => {
    const observer = scene.onAfterRenderObservable.add(() => {
      if (!scene.isReady()) return;
      observer.remove();
      clearTimeout(timeout);
      resolve(performance.now());
    });
    const timeout = setTimeout(() => {
      observer.remove();
      reject(new Error('Model batch render readiness timeout'));
    }, 20_000);
  });
}

export function createModelBenchmark(scene: Scene, camera: ArcRotateCamera) {
  new HemisphericLight('batch-fill', Vector3.Up(), scene);
  camera.alpha = Math.PI / 2;
  camera.beta = Math.PI / 2;
  camera.radius = 9;
  void scene.defaultMaterial;
  const probe = createModelLoadProbe(scene, camera);
  const resources = () => ({
    meshes: scene.meshes.length, geometries: scene.geometries.length,
    materials: scene.materials.length, multiMaterials: scene.multiMaterials.length, nodes: scene.transformNodes.length,
  });

  async function identify(text: string) {
    const bytes = new TextEncoder().encode(text);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hash = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
    return { text, bytes: bytes.length, hash };
  }
  let sources: Awaited<ReturnType<typeof identify>>[] = [];

  return {
    timeOrigin: performance.timeOrigin,
    async setSources(texts: string[]) {
      sources = await Promise.all(texts.map(identify));
    },
    async run(count: number, mode: 'shared' | 'unique', verify: boolean) {
      // Run the workload as an ordinary page task so the browser can observe long tasks.
      await new Promise(resolve => setTimeout(resolve, 0));
      const inputs = sources.slice(0, mode === 'shared' ? 1 : count);
      const baseline = resources();
      const templates: CharacterTemplate[] = [], instances: CharacterInstance[] = [];
      probe.start();
      const startedAt = performance.now();
      let result, disposeStartedAt: number, disposedAt: number;
      try {
        const driveInput = (window as Window & { __voxkeraDriveInput?: () => Promise<void> }).__voxkeraDriveInput;
        if (!driveInput) throw new Error('Model batch requires a trusted input driver');
        const input = driveInput();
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
        const compiledAt = performance.now();
        const jobs = compiled.map(({ asset, trace }) => {
          let timing: TemplateTiming | undefined;
          scene.metadata ??= {};
          scene.metadata[templateTiming] = (sample: TemplateTiming) => { timing = sample; };
          const templateStartedAt = performance.now();
          try {
            templates.push(createCharacterAssetTemplate(scene, asset));
            if (!timing) throw new Error('Missing template timings');
            return { ...trace, templateStartedAt, templateCreatedAt: performance.now(), timing };
          } finally {
            delete scene.metadata[templateTiming];
          }
        });
        const templatesReadyAt = performance.now();
        const columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns);
        for (let index = 0; index < count; index++) {
          const actor = templates[mode === 'shared' ? 0 : index]!.instantiate();
          instances.push(actor);
          const column = index % columns, row = Math.floor(index / columns);
          actor.root.position.set((column - (columns - 1) / 2) * 1.4, ((rows - 1) / 2 - row) * 1.25, 0);
        }
        const acceptedAt = performance.now();
        const readyRenderAt = await firstReadyRender(scene);
        const modelMeshes = instances.map(actor => collectRigMeshes(actor.root));
        const active = scene.getActiveMeshes();
        const visible = new Set(active.data.slice(0, active.length));
        await input;
        const load = await probe.finish();
        const fingerprints = verify ? await Promise.all((mode === 'shared' ? modelMeshes.slice(0, 1) : modelMeshes).map(modelFingerprint)) : undefined;
        result = {
          count, mode, startedAt, compiledAt, templatesReadyAt, acceptedAt, readyRenderAt, jobs,
          models: modelMeshes.map((meshes, index) => ({
            hash: inputs[mode === 'shared' ? 0 : index]!.hash, activeMeshes: meshes.filter(mesh => visible.has(mesh)).length,
            ...modelGeometryStats(meshes),
          })),
          output: modelGeometryStats(modelMeshes.flat()), resources: resources(),
          liveInstances: templates.map(template => template.liveInstances), baseline, load, fingerprints,
        };
      } finally {
        probe.stop();
        disposeStartedAt = performance.now();
        instances.forEach(instance => instance.dispose());
        templates.forEach(template => template.dispose());
        disposedAt = performance.now();
      }
      return { ...result, disposeStartedAt, disposedAt, afterDisposal: resources(),
        remainingInstances: templates.reduce((total, template) => total + template.liveInstances, 0) };
    },
  };
}
