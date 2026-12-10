import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { collectRigMeshes, createRuntimeModelPipeline, runtimeModelBackends,
  type RuntimeModelComputeBackend } from '@voxkera/voxel-babylon';
import owl from '../../examples/asset-game/public/assets/studio-owl.json?raw';

const wasmKernels = new URLSearchParams(location.search).has('extended')
  ? { 'wasm-scalar': '/scalar/v05.js', 'wasm-simd': '/simd/v05.js', 'wasm-rayon': '/rayon/v05.js' }
  : { 'wasm-scalar': '/v05.js' };
const source = new TextEncoder().encode(owl);
const engine = new Engine(document.querySelector('canvas'), true);
const scene = new Scene(engine);
new ArcRotateCamera('camera', -.6, 1.1, 5, Vector3.Zero(), scene);
new HemisphericLight('fill', Vector3.Up(), scene);
engine.runRenderLoop(() => scene.render());
const pipeline = createRuntimeModelPipeline(scene, { workers: 1, wasmKernels });
const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
Object.assign(window, {
  stageThreeBackends: runtimeModelBackends(wasmKernels),
  async benchmarkBackend(backend: RuntimeModelComputeBackend) {
    const start = performance.now();
    const { template, timings } = await pipeline.create(source, { backend, template: { targetHeight: 2 } });
    const readyMs = performance.now() - start;
    const { instances } = await pipeline.instantiateBatch(template, [{}, { position: [1, 0, 0] }]);
    await new Promise<void>(resolve => { scene.onAfterRenderObservable.addOnce(() => resolve()); });
    const renderedMs = performance.now() - start;
    const hashes = await Promise.all(collectRigMeshes(instances[0]!.root).map(async mesh => {
      const buffers = ['position', 'normal', 'color'].map(kind => Array.from(mesh.getVerticesData(kind)!));
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([buffers, Array.from(mesh.getIndices()!)])));
      return hex(digest);
    }));
    instances.forEach(instance => instance.dispose());
    template.dispose();
    return { readyMs, renderedMs, hashes, timings, meshes: scene.meshes.length, active: pipeline.status().active };
  },
  disposeBackendBenchmark() {
    pipeline.dispose();
    scene.dispose();
    engine.dispose();
    return { workers: pipeline.status().workers };
  },
});
