import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import {
  compileCharacterAsset,
  createCharacterLodTemplate,
  createRuntimeModelPipeline,
  createRuntimeModelCache,
  getCharacterTemplateFootprint,
} from '@voxkera/voxel-babylon';

const check = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
window.capture = async function (manifest, repeat) {
  const canvas = document.querySelector('canvas');
  const engine = new Engine(canvas, false, { preserveDrawingBuffer: true });
  const source = new Uint8Array(await (await fetch('/source')).arrayBuffer());
  const artifact = new Uint8Array(await (await fetch('/packet')).arrayBuffer());
  const recipe = JSON.parse(new TextDecoder().decode(source));
  const palette = Object.fromEntries(
    recipe.palette
      .filter((p) => !p.surface?.emissiveStrength || !p.surface.emissive.some((v) => v > 0))
      .map((p) => [
        p.id,
        {
          emissive: p.color.map((c) => c * 0.25),
          emissiveStrength: 0.65,
          useEmissiveAsIllumination: false,
        },
      ]),
  );
  const options = { origin: 'ground', targetHeight: 3, compactMaterials: true, materials: { palette } };
  const request = {
    geometry: manifest.geometry,
    template: options,
    roles: { clips: recipe.clips.map((c) => c.id), sockets: recipe.sockets.map((s) => s.id) },
  };
  const createCache = () => createRuntimeModelCache({ maxBytes: 32 << 20 });
  const rows = [],
    images = {};
  async function run(mode, cache, capture) {
    const scene = new Scene(engine);
    const camera = new ArcRotateCamera('eye', 1.2, 1.35, 10, new Vector3(0, 1.5, 0), scene);
    camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
    new HemisphericLight('sky', Vector3.Up(), scene);
    const base = [
      scene.meshes,
      scene.geometries,
      scene.textures,
      scene.materials,
      scene.multiMaterials,
      scene.transformNodes,
    ].map((x) => x.length);
    const pipe =
      mode === 'direct'
        ? null
        : createRuntimeModelPipeline(scene, {
            workers: 1,
            maxModelBytes: 16 << 20,
            cache,
            workerUrl: '/worker.js',
            preparation: { backend: 'worker-transfer' },
          });
    let result, actor;
    try {
      const start = performance.now();
      if (mode === 'restore' || mode === 'corrupt') {
        const input = artifact.slice();
        if (mode === 'corrupt') input[input.length - 1] ^= 1;
        const accepted = await cache.restore(input, manifest.sha256);
        check(accepted === (mode === 'restore'), 'invalid restore outcome');
      }
      const restoreMs = performance.now() - start;
      if (pipe) result = await pipe.create(source, request);
      else {
        const parsed = compileCharacterAsset(recipe);
        check(parsed.ok, 'Direct compile failed');
        result = createCharacterLodTemplate(scene, parsed.asset, options);
      }
      const ready = performance.now();
      actor = result.template.instantiate();
      const spawned = performance.now();
      const status = pipe?.status();
      const row = {
        mode,
        restoreMs,
        readyMs: ready - start,
        instantiateMs: spawned - ready,
        footprint: getCharacterTemplateFootprint(result.template),
        timings: result.timings,
        workers: status?.workersStarted,
        publication: status?.publication,
        cache: cache?.status(),
        triangles: (result.lod ?? result.report).triangles,
      };
      if (pipe) {
        check(
          status.reservedBytes === 0 && status.preparedBytes === 0 && status.sourceBytes === 0,
          'lease not released',
        );
        const hit = mode === 'restore' || mode === 'warm';
        check(
          result.timings.cache === (hit ? 'hit' : mode === 'no-cache' ? 'off' : 'miss'),
          'wrong cache state',
        );
        check(status.workersStarted === Number(!hit), 'unexpected worker start');
        if (cache) check(result.timings.cacheKey === manifest.key, 'stale key');
        if (hit)
          check(
            !result.timings.compileMs && !result.timings.meshMs && !result.timings.packMs,
            'unexpected preparation',
          );
      }
      if (capture) {
        const shots = (images[mode] = {});
        for (const [i, pixels] of [216, 135, 72].entries()) {
          const half = (3 * canvas.height) / (2 * pixels);
          camera.orthoLeft = camera.orthoBottom = -half;
          camera.orthoRight = camera.orthoTop = half;
          actor.sampleClip(recipe.clips[i].id, recipe.clips[i].duration * 0.5);
          if (i === 1) actor.setMaterialOverrides({ all: { tint: [1, 0.55, 0.55] } });
          if (i === 2) actor.clearMaterialOverrides();
          scene.render();
          await scene.whenReadyAsync();
          scene.render();
          check(actor.lod.level === i, 'unexpected level');
          const tris = actor.root
            .getChildMeshes()
            .filter((m) => m.isEnabled())
            .reduce((n, m) => n + m.getTotalIndices() / 3, 0);
          check(tris === row.triangles[i], 'bad geometry');
          shots[pixels] = canvas.toDataURL().split(',')[1];
        }
      }
      rows.push(row);
    } finally {
      pipe?.dispose();
      result?.template.dispose();
      actor?.dispose();
      const after = [
        scene.meshes,
        scene.geometries,
        scene.textures,
        scene.materials,
        scene.multiMaterials,
        scene.transformNodes,
      ].map((x) => x.length);
      check(
        after.every((n, i) => n === base[i]),
        'Scene resources leaked ' + base + ' -> ' + after,
      );
      scene.dispose();
    }
  }
  try {
    await run('direct', undefined, true);
    for (let i = 0; i < repeat; i++) {
      const cache = createCache();
      await run('no-cache', undefined, i === 0);
      await run('cold', cache, i === 0);
      await run('warm', cache, i === 0);
      cache.clear();
      check(cache.status().bytes === 0, 'cache leak');
      await run('restore', createCache(), i === 0);
    }
    await run('corrupt', createCache(), true);
    return { rows, images };
  } finally {
    engine.dispose();
  }
};
