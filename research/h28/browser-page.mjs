import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import { collectRigMeshes, createCharacterAssetTemplate } from '@voxkera/voxel-babylon';
import { modelFingerprint, modelGeometryStats } from '../../examples/character/src/model-geometry-stats.ts';
import { actualCompiler, irCompiler } from './ir.mjs';
import { buildArtifact, CompilerCache, compileArtifact } from './artifact.mjs';

const templateTiming = Symbol.for('@voxkera/voxel-babylon/character-template-timing');
const canvas = document.querySelector('#canvas');
const engine = new Engine(canvas, true);
const scene = new Scene(engine);
const camera = new ArcRotateCamera('H28-camera', Math.PI / 2, Math.PI / 2, 9, Vector3.Zero(), scene);
new HemisphericLight('H28-light', Vector3.Up(), scene);
void scene.defaultMaterial;
let operation;
let previousFrame;
let lastFrame;
engine.runRenderLoop(() => {
  const started = performance.now();
  scene.render();
  const finished = performance.now();
  lastFrame = { started, finished, alpha: camera.alpha };
  if (operation && previousFrame !== undefined) operation.frames.push({ started, intervalMs: started - previousFrame });
  if (operation?.checkVisible && !operation.ready && scene.isReady()) {
    const visibleActors = operation.checkVisible();
    if (visibleActors === operation.expectedActors) operation.ready = { finished, visibleActors };
  }
  if (operation?.input && operation.input.presentAt === undefined && lastFrame.alpha === operation.input.alpha) {
    operation.input.presentAt = finished;
  }
  previousFrame = started;
});

window.addEventListener('keydown', event => {
  if (!event.isTrusted || !operation || operation.input || event.code !== 'KeyD') return;
  camera.alpha += .02;
  operation.input = { eventAt: event.timeStamp, handlerAt: performance.now(), alpha: camera.alpha };
});

function counters() {
  return { meshes: scene.meshes.length, geometries: scene.geometries.length,
    materials: scene.materials.length, nodes: scene.transformNodes.length };
}

const rooted = async (test, timeout = 15_000) => {
  const until = performance.now() + timeout;
  while (!test()) {
    if (performance.now() > until) throw new Error('H28 timed out waiting for a confirmed render');
    await new Promise(resolve => setTimeout(resolve, 3));
  }
};

let artifacts = new Map();
let caches = new Map();
let heldAssets = [];

async function compile(source, variant) {
  if (variant === 'baseline') return actualCompiler(source);
  if (variant === 'offline') return compileArtifact(source, 'combined', artifacts.get(source));
  if (variant.startsWith('cache-')) return caches.get(variant).compile(source, 'combined');
  return irCompiler(source, variant);
}

async function prepare(variant, sources) {
  if (variant === 'offline') {
    for (const source of new Set(sources)) {
      if (!artifacts.has(source)) artifacts.set(source, await buildArtifact(source, 'combined'));
    }
  }
  if (variant.startsWith('cache-') && !caches.has(variant)) {
    caches.set(variant, new CompilerCache({ maxEntries: 16, maxBytes: 4 * 1024 * 1024, topology: variant === 'cache-topology' }));
  }
}

async function run({ sources, variant, instanceCount, verify, input }) {
  if (operation) throw new Error('H28 operation is already active');
  await rooted(() => lastFrame !== undefined);
  const startedAt = performance.now();
  const before = counters();
  const previousAlpha = camera.alpha;
  const previousRadius = camera.radius;
  const templates = [], actors = [], stages = [];
  if (instanceCount > 16) camera.radius = 9 * Math.ceil(Math.sqrt(instanceCount)) / 4;
  operation = { frames: [], input: undefined };
  let inputDelivery;
  try {
    if (input) inputDelivery = window.__h28DriveInput();
    for (const source of sources) {
      const start = performance.now();
      const { result, ...timings } = await compile(source, variant);
      const compiledAt = performance.now();
      if (!result.ok) throw new Error(JSON.stringify(result.errors));
      let graphics;
      scene.metadata ??= {};
      scene.metadata[templateTiming] = timings => { graphics = timings; };
      try {
        templates.push(createCharacterAssetTemplate(scene, result.asset));
      } finally { delete scene.metadata[templateTiming]; }
      if (!graphics) throw new Error('Public H28 template diagnostics did not report timings');
      stages.push({ ...timings, ...graphics, sourceBytes: new TextEncoder().encode(source).length,
        compiledMs: compiledAt - start, templateMs: performance.now() - compiledAt });
    }
    const spawningAt = performance.now();
    const columns = Math.ceil(Math.sqrt(instanceCount));
    for (let index = 0; index < instanceCount; index++) {
      const template = templates[sources.length === 1 ? 0 : index];
      const actor = template.instantiate();
      actors.push(actor);
      actor.root.position.set((index % columns - (columns - 1) / 2) * 1.4,
        ((columns - 1) / 2 - Math.floor(index / columns)) * 1.25, 0);
    }
    const acceptedAt = performance.now();
    const meshes = actors.map(actor => collectRigMeshes(actor.root));
    operation.expectedActors = instanceCount;
    operation.checkVisible = () => {
      const active = scene.getActiveMeshes();
      const visible = new Set(active.data.slice(0, active.length));
      return meshes.filter(actor => actor.some(mesh => visible.has(mesh))).length;
    };
    await rooted(() => operation.ready);
    const { finished: readyAt, visibleActors } = operation.ready;
    if (inputDelivery) {
      await inputDelivery;
      await rooted(() => operation.input?.presentAt !== undefined);
    }
    const event = operation.input;
    const result = {
      readyMs: readyAt - startedAt, preparedMs: acceptedAt - startedAt, spawnMs: acceptedAt - spawningAt,
      renderWaitMs: readyAt - acceptedAt, stages, visibleActors,
      geometry: modelGeometryStats(meshes.flat()), resources: counters(),
      frames: operation.frames.filter(frame => frame.started >= startedAt && frame.started <= readyAt),
      input: event ? { ...event, duringPreparation: event.eventAt <= readyAt,
        inputToHandlerMs: event.handlerAt - event.eventAt, inputToFrameMs: event.presentAt - event.eventAt } : null,
      cache: caches.get(variant)?.stats(),
    };
    if (verify) result.fingerprints = await Promise.all(meshes.map(modelFingerprint));
    return result;
  } finally {
    actors.forEach(actor => actor.dispose());
    templates.forEach(template => template.dispose());
    camera.alpha = previousAlpha;
    camera.radius = previousRadius;
    operation = undefined;
    if (JSON.stringify(before) !== JSON.stringify(counters())) throw new Error('H28 template teardown leaked scene resources');
  }
}

window.__h28 = {
  run, prepare,
  async retain(source, variant, count) {
    if (heldAssets.length || operation) throw new Error('Retention profiling already active');
    for (let index = 0; index < count; index++) {
      const { result } = await compile(source, variant);
      if (!result.ok) throw new Error(JSON.stringify(result.errors));
      heldAssets.push(result.asset);
    }
    return { count: heldAssets.length, voxels: heldAssets.reduce((sum, asset) => sum + asset.metrics.voxels, 0) };
  },
  release() { heldAssets = []; },
  clear() {
    const before = [...caches.values()].map(cache => cache.stats());
    for (const cache of caches.values()) cache.close();
    const after = [...caches.values()].map(cache => cache.stats());
    caches = new Map();
    artifacts = new Map();
    heldAssets = [];
    return { before, after, scene: counters() };
  },
};
window.addEventListener('pagehide', () => {
  engine.stopRenderLoop();
  scene.dispose();
  engine.dispose();
});
