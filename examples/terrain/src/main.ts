import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createTerrainDiagnostics } from './diagnostics.js';
import { createDirtyMeshing } from './dirty-meshing.js';
import { createTerrainMesher, parseTerrainBackend } from './meshing-backend.js';
import type { TerrainMesh } from './mesh-buffers.js';
import { uploadTerrainMesh } from './mesh-upload.js';
import { chunkIds, makeWorld, type ChunkSide, type Fixture, type Point, type World } from './world.js';
import './style.css';

type Motion = 'walk' | 'sprint' | 'teleport' | 'oscillate';
type Frame = { start: number; end: number; intervalMs?: number; position: number[]; target: number[]; visible: number[] };
type ChunkResource = { mesh: Mesh | undefined; geometry: TerrainMesh; geometryBytes: number };

const canvas = document.querySelector<HTMLCanvasElement>('#terrain')!;
const engine = new Engine(canvas, true);
const scene = new Scene(engine);
const query = new URLSearchParams(location.search);
const mesher = createTerrainMesher(parseTerrainBackend(query.get('mesh-backend')),
  query.get('mesh-workers') === '2' ? 2 : 4);
scene.clearColor = new Color4(.09, .14, .2, 1);
const camera = new ArcRotateCamera('terrain-camera', -Math.PI / 2, .95, 22, Vector3.Zero(), scene);
const diagnostics = query.get('terrain-benchmark') === '1' && query.get('terrain-diagnostics') === '1'
  ? createTerrainDiagnostics(scene, camera) : undefined;
camera.attachControl(canvas, true);
const light = new HemisphericLight('terrain-sky', new Vector3(.3, 1, -.4), scene);
light.groundColor.set(.29, .31, .35);
const material = new StandardMaterial('terrain', scene);
material.specularColor.setAll(0);
const status = document.querySelector<HTMLOutputElement>('#terrain-status')!;
const published = new Map<number, ChunkResource>();
const activeIds = new Map<Mesh, number>();
const drawnChunks = new Set<Mesh>();
type Publication = { meshes: Set<Mesh>; first?: { start: number; end: number; chunks: number[] } };
let publication: Publication | undefined;
let world: World, previousFrame: number | undefined, task = 0, generation = 0;
type BuildResult = Awaited<ReturnType<typeof mesher.build>>[number];
let updates: ReturnType<typeof createDirtyMeshing<BuildResult, ReturnType<typeof submitMeshes>[number]>> | undefined;
let waiter: { ready: boolean; resolve: (frame: Frame) => void; reject: (error: Error) => void; timeout: number } | undefined;

const resources = () => ({ meshes: scene.meshes.length, geometries: scene.geometries.length });
const resize = () => engine.resize();
window.addEventListener('resize', resize);
engine.runRenderLoop(() => {
  drawnChunks.clear();
  diagnostics?.beforeFrame();
  const start = performance.now();
  scene.render();
  const end = performance.now();
  const intervalMs = previousFrame === undefined ? undefined : start - previousFrame;
  previousFrame = start;
  diagnostics?.afterFrame(start, end, intervalMs);
  if (publication && !publication.first) {
    const chunks = [...drawnChunks].filter(mesh => publication?.meshes.has(mesh)).map(mesh => activeIds.get(mesh)!);
    if (chunks.length) publication.first = { start, end, chunks: chunks.sort((a, b) => a - b) };
  }
  if (!waiter || (waiter.ready && !scene.isReady())) return;
  const active = scene.getActiveMeshes();
  const visible: number[] = [];
  for (let i = 0; i < active.length; i++) {
    const mesh = active.data[i];
    if (mesh instanceof Mesh && activeIds.has(mesh)) visible.push(activeIds.get(mesh)!);
  }
  visible.sort((a, b) => a - b);
  const current = waiter;
  waiter = undefined;
  clearTimeout(current.timeout);
  current.resolve({ start, end, intervalMs, visible, position: camera.position.asArray(), target: camera.target.asArray() });
});

function frame(ready = false) {
  if (waiter) throw new Error('Already waiting for a terrain frame');
  return new Promise<Frame>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      waiter = undefined;
      reject(new Error('Terrain frame timeout'));
    }, 20_000);
    waiter = { ready, resolve, reject, timeout };
  });
}

function remove(mesh: Mesh | undefined) {
  if (!mesh) return;
  activeIds.delete(mesh);
  mesh.dispose();
}

function clear() {
  generation++;
  updates?.close();
  updates = undefined;
  publication = undefined;
  for (const { mesh } of published.values()) remove(mesh);
  published.clear();
  return resources();
}

function pose(x: number, z: number) {
  camera.setTarget(new Vector3(x, world.side * .45, z), false, false, true);
}

function submitMeshes(results: BuildResult[]) {
  const next = new Map<number, ChunkResource>();
  const traces = [];
  try {
    for (const { geometry, trace } of results) {
      const id = trace.chunk;
      const submitStartedAt = performance.now();
      const mesh = trace.quads ? new Mesh(`terrain:${id}`, scene) : undefined;
      const entry = { mesh, geometry, geometryBytes: 0 };
      next.set(id, entry);
      if (mesh) {
        mesh.material = material;
        mesh.isPickable = false;
        uploadTerrainMesh(mesh, geometry);
        if (diagnostics) mesh.onAfterRenderObservable.add(() => { drawnChunks.add(mesh); });
      }
      const submittedAt = performance.now();
      const indexBuffer = mesh?.geometry?.getIndexBuffer();
      if (mesh && (!indexBuffer || mesh.getTotalIndices() !== geometry.indices.length ||
        mesh.getTotalVertices() !== geometry.positions.length / 3)) throw new Error('Incomplete Babylon terrain upload');
      const indicesBytes = geometry.indices.length * (indexBuffer?.is32Bits ? 4 : 2);
      const outputBytes = 4 * (geometry.positions.length + geometry.normals.length + geometry.colors.length) + indicesBytes;
      entry.geometryBytes = outputBytes;
      traces.push({ taskId: ++task, generation, ...trace, submittedAt, submitStartedAt, outputBytes,
        indexBytes: indexBuffer ? (indexBuffer.is32Bits ? 4 : 2) : 0, triangles: geometry.indices.length / 3 });
    }
  } catch (error) {
    for (const { mesh } of next.values()) remove(mesh);
    throw error;
  }
  for (const [id, entry] of next) {
    remove(published.get(id)?.mesh);
    published.set(id, entry);
    if (entry.mesh) activeIds.set(entry.mesh, id);
  }
  if (diagnostics) {
    diagnostics.submitted(traces.reduce((total, chunk) => total + chunk.outputBytes, 0));
    publication = { meshes: new Set([...next.values()].flatMap(({ mesh }) => mesh ? [mesh] : [])) };
  }
  return traces;
}

function terrainUpdates() {
  const current = world;
  return updates ??= createDirtyMeshing(flush => { requestAnimationFrame(flush); },
    ids => mesher.build(current, ids, () => new Promise(resolve => requestAnimationFrame(resolve))),
    current.isCurrent, submitMeshes);
}

async function reset(fixture: Fixture, side: ChunkSide = 16, seed = 417, count = chunkIds.length) {
  await frame();
  const startedAt = performance.now();
  clear();
  world = makeWorld(side, fixture, seed, count);
  const worldReadyAt = performance.now();
  camera.alpha = -Math.PI / 2;
  camera.beta = .95;
  camera.radius = side * 1.28;
  camera.lowerRadiusLimit = side * .25;
  camera.upperRadiusLimit = side * 4;
  pose(side * .5, side * .72);
  const chunks = await terrainUpdates().enqueue(world.ids);
  const acceptedAt = performance.now();
  const rendered = await frame(true);
  status.textContent = `${fixture} · ${resources().meshes} chunks · ${chunks.reduce((total, chunk) => total + chunk.quads, 0).toLocaleString('en')} quads`;
  return { fixture, side, seed, generation, startedAt, worldReadyAt, acceptedAt, rendered, chunks, resources: resources(),
    firstVisible: publication?.first, mesher: mesher.status() };
}

async function rebuild() {
  await frame();
  const startedAt = performance.now();
  const chunks = await terrainUpdates().enqueue(world.ids);
  const acceptedAt = performance.now();
  const rendered = await frame(true);
  return { startedAt, chunks, acceptedAt, rendered, firstVisible: publication?.first };
}

async function move(motion: Motion, steps: number) {
  const startX = world.side * .5, endX = world.width - startX;
  const depth = world.side * .72;
  const seam = world.side - .5;
  const framePath = [];
  pose(motion === 'oscillate' ? seam - world.side * .45 : startX, depth);
  await frame();
  const startedAt = performance.now();
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    switch (motion) {
      case 'walk':
      case 'sprint':
        pose(startX + t * (endX - startX), depth + t * world.side * .34);
        break;
      case 'teleport':
        pose(step % 2 ? endX : startX, step % 2 ? depth + world.side * .34 : depth);
        break;
      case 'oscillate':
        pose(seam + (step % 2 ? 1 : -1) * world.side * .45, depth);
        break;
    }
    framePath.push(await frame());
  }
  return { motion, startedAt, frames: framePath };
}

function seamPoints(step: number): Point[] {
  const side = world.side;
  const x = side - 1, y = (side >> 1) + (step % 3) - 1, z = side - 3 + (step % 5);
  return [[x, y, z], [x + 1, y, z], [x, y, z + 1]];
}

async function brush(steps: number, verifyEach = false, compare = false) {
  const side = world.side;
  pose(side - .5, side - .5);
  await frame();
  const samples = [];
  for (let index = 0; index < steps; index++) {
    const points = seamPoints(world.epoch);
    const driveInput = diagnostics && (window as Window & { __voxkeraTerrainDriveInput?: () => Promise<void> }).__voxkeraTerrainDriveInput;
    if (driveInput) {
      // Yield through a regular page task so the browser can observe long tasks.
      await new Promise(resolve => setTimeout(resolve, 0));
      camera.alpha = -Math.PI / 2;
      diagnostics?.armInput();
    }
    const startedAt = performance.now();
    const dispatchedInput = driveInput && driveInput();
    const { edits, dirty } = world.brush(points);
    const replacedChunks = dirty.filter(id => published.get(id)?.mesh).length;
    const chunks = await terrainUpdates().enqueue(dirty);
    const acceptedAt = performance.now();
    const rendered = await frame(true);
    if (dispatchedInput) {
      await dispatchedInput;
      if (!diagnostics?.readInput()) await frame();
    }
    const audit = verifyEach ? await inspect() : undefined;
    const meshHashes = compare ? await hashChunks(dirty) : undefined;
    samples.push({ step: index + 1, generation, epoch: world.epoch, startedAt, edits, dirty, chunks, acceptedAt, rendered,
      resources: resources(), audit, meshHashes, replacedChunks, input: diagnostics?.readInput(), firstVisible: publication?.first });
    if (compare) await frame();
  }
  status.textContent = `Seam edits · ${world.epoch} brush strokes`;
  return samples;
}

async function hashChunks(ids: readonly number[]) {
  const { fingerprintMeshes } = await import('./audit.js');
  return fingerprintMeshes(ids.map(id => [id, published.get(id)!.geometry] as const));
}

async function inspect() {
  const { auditSurface, fingerprintMeshes } = await import('./audit.js');
  const binary = new Uint8Array(await crypto.subtle.digest('SHA-256', world.cells));
  const contentHash = [...binary].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const meshes = new Map([...published].map(([id, entry]) => [id, entry.geometry]));
  const audit = auditSurface(world, meshes);
  return { contentHash, meshHashes: await fingerprintMeshes(meshes), epoch: world.epoch, ...audit, resources: resources() };
}

window.addEventListener('pagehide', () => {
  window.removeEventListener('resize', resize);
  if (waiter) {
    clearTimeout(waiter.timeout);
    waiter.reject(new Error('Terrain page disposed'));
    waiter = undefined;
  }
  engine.stopRenderLoop();
  mesher.close();
  clear();
  scene.dispose();
  engine.dispose();
}, { once: true });

const controls = document.querySelector<HTMLElement>('#terrain-controls')!;
const fixture = document.querySelector<HTMLSelectElement>('#fixture')!;
async function interact(action: () => Promise<unknown>) {
  const inputs = controls.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button,select');
  inputs.forEach(input => { input.disabled = true; });
  try { await action(); }
  catch (error) { status.textContent = String(error); }
  finally { inputs.forEach(input => { input.disabled = false; }); }
}
fixture.onchange = () => { void interact(() => reset(fixture.value as Fixture)); };
const steps: Record<Motion, number> = { walk: 36, sprint: 12, teleport: 6, oscillate: 18 };
controls.querySelectorAll<HTMLButtonElement>('[data-motion]').forEach(button => {
  const motion = button.dataset.motion as Motion;
  button.onclick = () => { void interact(() => move(motion, steps[motion])); };
});
document.querySelector<HTMLButtonElement>('#brush')!.onclick = () => {
  if (!world) return;
  pose(world.side - .5, world.side - .5);
  const { dirty } = world.brush(seamPoints(world.epoch));
  void terrainUpdates().enqueue(dirty).then(() => {
    status.textContent = `Seam edits · ${world.epoch} brush strokes`;
  }, error => {
    if (error?.name !== 'AbortError') status.textContent = String(error);
  });
};

if (query.get('terrain-benchmark') === '1') {
  Object.assign(window, { __voxkeraTerrain: {
    reset, rebuild, move, brush, inspect, clear, timeOrigin: performance.timeOrigin, mesherStatus: () => mesher.status(),
    updateStatus: () => updates?.status(),
    memoryState() {
      return { ...resources(), geometryBytes: [...published.values()].reduce((total, entry) => total + entry.geometryBytes, 0) };
    },
    async telemetry(finish = false) {
      if (finish && diagnostics) {
        diagnostics.pause();
        for (let i = 0; i < 8; i++) await frame();
        diagnostics.finish();
      }
      return diagnostics?.drain();
    },
  } });
} else {
  void interact(() => reset('mixed'));
}
