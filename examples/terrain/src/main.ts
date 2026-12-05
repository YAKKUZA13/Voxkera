import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { BoundingBox } from '@babylonjs/core/Culling/boundingBox.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createTerrainDiagnostics } from './diagnostics.js';
import { createDirtyMeshing } from './dirty-meshing.js';
import { createTerrainMesher, parseTerrainBackend } from './meshing-backend.js';
import { isMeshBuffers, type TerrainMesh } from './mesh-buffers.js';
import { replaceMeshPlanes } from './mesh-planes.js';
import { uploadTerrainMesh } from './mesh-upload.js';
import { canReuseRangeSlot, createRangeSlot, finishRangeSlot, rangeAllocationBytes, rangeUploads, submitRange,
  verifyGpuMesh, type RangeSlot } from './mesh-upload-ranges.js';
import { SupersededMesh, type MeshPriority } from './meshing-window.js';
import { createTerrainVisibility, type TerrainVisibilityMode } from './visibility.js';
import { chunkIds, makeWorld, type ChunkSide, type Fixture, type Point, type World } from './world.js';
import './style.css';

type Motion = 'walk' | 'sprint' | 'teleport' | 'oscillate';
type Frame = { start: number; end: number; intervalMs?: number; position: number[]; target: number[]; visible: number[];
  drawn?: number[]; selection?: ReturnType<ReturnType<typeof createTerrainVisibility>['sample']>;
  pixels?: { hash: string; differentFromFirst: number } };
type ChunkResource = { mesh: Mesh | undefined; geometry: TerrainMesh; geometryBytes: number; epoch: number; slot?: RangeSlot };
type EditCommand = { points: Point[]; material?: number };

const canvas = document.querySelector<HTMLCanvasElement>('#terrain')!;
const engine = new Engine(canvas, true);
const scene = new Scene(engine);
const query = new URLSearchParams(location.search);
const measureVisibility = query.get('terrain-benchmark') === '1' && query.get('terrain-culling-test') === '1';
const useRanges = query.get('mesh-upload') === 'ranges';
const gl = engine.webGLVersion === 2 && (useRanges || query.get('terrain-benchmark') === '1') ? canvas.getContext('webgl2') : null;
const rangeGL = useRanges ? gl : null;
const visibilityCooldown = query.get('visibility-cooldown') === '2' ? 2 : 0;
const requestedUpdate = query.get('mesh-update');
const updateMode = requestedUpdate === 'full' || requestedUpdate === 'brick' || requestedUpdate === 'mask'
  ? requestedUpdate : 'chunk';
const mesher = createTerrainMesher(parseTerrainBackend(query.get('mesh-backend')),
  query.get('mesh-workers') === '2' ? 2 : 4);
scene.clearColor = new Color4(.09, .14, .2, 1);
const camera = new ArcRotateCamera('terrain-camera', -Math.PI / 2, .95, 22, Vector3.Zero(), scene);
const diagnostics = query.get('terrain-benchmark') === '1' && query.get('terrain-diagnostics') === '1'
  ? createTerrainDiagnostics(scene, camera, measureVisibility) : undefined;
camera.attachControl(canvas, true);
const light = new HemisphericLight('terrain-sky', new Vector3(.3, 1, -.4), scene);
light.groundColor.set(.29, .31, .35);
const material = new StandardMaterial('terrain', scene);
material.specularColor.setAll(0);
const status = document.querySelector<HTMLOutputElement>('#terrain-status')!;
const published = new Map<number, ChunkResource>();
const spares = new Map<number, RangeSlot>();
const activeIds = new Map<Mesh, number>();
const visibility = measureVisibility ? createTerrainVisibility(scene, () => activeIds.keys()) : undefined;
const drawnChunks = new Set<Mesh>();
type Publication = { meshes: Set<Mesh>; first?: { start: number; end: number; chunks: number[] } };
let publication: Publication | undefined;
let world: World, previousFrame: number | undefined, task = 0, generation = 0;
type BuildResult = Awaited<ReturnType<typeof mesher.build>>[number];
let updates: ReturnType<typeof createDirtyMeshing<BuildResult, Awaited<ReturnType<typeof submitMeshes>>[number]>> | undefined;
let waiter: { ready: boolean; capture: boolean; resolve: (frame: Frame) => void; reject: (error: Error) => void; timeout: number } | undefined;
const configuredKiB = Number(query.get('upload-kib'));
const uploadBudget = { jobs: 32, bytes: (Number.isSafeInteger(configuredKiB) && configuredKiB >= 4 && configuredKiB <= 8192
  ? configuredKiB : 8192) * 1024 };
const uploadStats = { peakJobs: 0, peakBytes: 0, oversized: 0, discardedMeshes: 0, created: 0, disposed: 0, reused: 0, dirtyWrites: 0 };
let cancelAtUploadBoundary = false;
let interruptUpload: (() => void) | undefined;
function yieldFrame(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const handle = requestAnimationFrame(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
    const abort = () => {
      cancelAnimationFrame(handle);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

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
    if (chunks.length) {
      publication.first = { start, end, chunks: chunks.sort((a, b) => a - b) };
      publication.meshes.clear();
    }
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
  const sample: Frame = { start, end, intervalMs, visible, position: camera.position.asArray(), target: camera.target.asArray() };
  if (visibility) {
    sample.selection = visibility.sample();
    sample.drawn = [...drawnChunks].map(mesh => activeIds.get(mesh)!).sort((a, b) => a - b);
  }
  if (current.capture && gl) {
    const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let differentFromFirst = 0;
    for (let i = 4; i < pixels.length; i += 4) {
      if (pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1] || pixels[i + 2] !== pixels[2]) differentFromFirst++;
    }
    void crypto.subtle.digest('SHA-256', pixels).then(digest => {
      const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      current.resolve({ ...sample, pixels: { hash, differentFromFirst } });
    }, current.reject);
  } else current.resolve(sample);
});

function frame(ready = false, capture = false) {
  if (waiter) throw new Error('Already waiting for a terrain frame');
  return new Promise<Frame>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      waiter = undefined;
      reject(new Error('Terrain frame timeout'));
    }, 20_000);
    waiter = { ready, capture, resolve, reject, timeout };
  });
}

function unpublish(mesh: Mesh) {
  activeIds.delete(mesh);
  drawnChunks.delete(mesh);
  publication?.meshes.delete(mesh);
}

function remove(mesh: Mesh | undefined) {
  if (!mesh) return;
  unpublish(mesh);
  mesh.dispose();
  uploadStats.disposed++;
}

function clear() {
  generation++;
  updates?.close();
  updates = undefined;
  publication = undefined;
  for (const { mesh } of published.values()) remove(mesh);
  for (const { mesh } of spares.values()) remove(mesh);
  published.clear();
  spares.clear();
  visibility?.invalidate();
  return resources();
}

function pose(x: number, z: number) {
  camera.setTarget(new Vector3(x, world.side * .45, z), false, false, true);
}

async function submitMeshes(results: BuildResult[], signal: AbortSignal, current: () => boolean) {
  const next = new Map<number, ChunkResource>();
  const traces = [];
  let frameJobs = 0, frameBytes = 0;
  const discard = () => {
    for (const { mesh } of next.values()) {
      if (mesh) uploadStats.discardedMeshes++;
      remove(mesh);
    }
    next.clear();
  };
  function check() {
    signal.throwIfAborted();
    if (!current()) throw new SupersededMesh();
    if (rangeGL?.isContextLost()) throw new Error('Terrain WebGL context is lost');
  }
  function advanceFrame(bytes: number) {
    if (!frameJobs || (frameJobs < uploadBudget.jobs && frameBytes + bytes <= uploadBudget.bytes)) return;
    const interrupt = interruptUpload;
    interruptUpload = undefined;
    interrupt?.();
    if (cancelAtUploadBoundary) {
      cancelAtUploadBoundary = false;
      clear();
    }
    return yieldFrame(signal).then(() => {
      check();
      frameJobs = frameBytes = 0;
    });
  }
  function submitted(bytes: number) {
    frameJobs++;
    frameBytes += bytes;
    uploadStats.peakJobs = Math.max(uploadStats.peakJobs, frameJobs);
    uploadStats.peakBytes = Math.max(uploadStats.peakBytes, frameBytes);
    if (bytes > uploadBudget.bytes) uploadStats.oversized++;
    diagnostics?.submitted(bytes);
  }
  signal.addEventListener('abort', discard, { once: true });
  try {
    check();
    for (const result of results) {
      const { trace } = result;
      const id = trace.chunk;
      const assemblyStartedAt = performance.now();
      const previous = published.get(id);
      const geometry = trace.planes && previous
        ? replaceMeshPlanes(previous.geometry, result.geometry, world.origin(id), world.regionSide, trace.planes)
        : result.geometry;
      const assembledAt = performance.now();
      const quads = geometry.materialIds.length;
      const attributes = 4 * (geometry.positions.length + geometry.normals.length + geometry.colors.length);
      const typed = isMeshBuffers(geometry) ? geometry : undefined;
      const spare = spares.get(id);
      const reuse = Boolean(quads && rangeGL && typed && spare && canReuseRangeSlot(spare, typed));
      const estimate = attributes + geometry.indices.length * (typed?.indices.BYTES_PER_ELEMENT ?? 4);
      const allocation = quads && rangeGL && typed ? rangeAllocationBytes(typed) : estimate;
      if (!reuse) {
        const pause = advanceFrame(allocation);
        if (pause) await pause;
      }
      const submitStartedAt = performance.now();
      const entry: ChunkResource = { mesh: undefined, geometry, geometryBytes: 0, epoch: trace.epoch };
      next.set(id, entry);
      let outputBytes = 0, dirtyWrites = 0, waitedMs = 0;
      if (spare) {
        spares.delete(id);
        if (!reuse) remove(spare.mesh);
      }
      if (reuse && rangeGL && typed && spare) {
        entry.slot = spare;
        entry.mesh = spare.mesh;
        uploadStats.reused++;
        for (const range of rangeUploads(spare, typed, uploadBudget.bytes)) {
          const bytes = range.data.byteLength;
          const pause = advanceFrame(bytes);
          if (pause) {
            const waitingAt = performance.now();
            await pause;
            waitedMs += performance.now() - waitingAt;
          }
          submitRange(rangeGL, range);
          outputBytes += bytes;
          dirtyWrites++;
          submitted(bytes);
        }
        uploadStats.dirtyWrites += dirtyWrites;
        finishRangeSlot(spare, typed);
      } else {
        if (quads) {
          const mesh = new Mesh(`terrain:${id}`, scene);
          entry.mesh = mesh;
          uploadStats.created++;
          mesh.setEnabled(false);
          mesh.material = material;
          mesh.isPickable = false;
          if (rangeGL && typed) entry.slot = createRangeSlot(mesh, typed);
          else uploadTerrainMesh(mesh, geometry);
          if (diagnostics) mesh.onAfterRenderObservable.add(() => { drawnChunks.add(mesh); });
        }
        outputBytes = entry.slot?.bytes ?? attributes + geometry.indices.length * (entry.mesh?.geometry?.getIndexBuffer()?.is32Bits ? 4 : 2);
        submitted(outputBytes);
      }
      const submittedAt = performance.now();
      const indexBuffer = entry.mesh?.geometry?.getIndexBuffer();
      if (entry.mesh && (!indexBuffer || entry.mesh.subMeshes[0]?.indexCount !== geometry.indices.length ||
        entry.mesh.subMeshes[0]?.verticesCount !== geometry.positions.length / 3)) throw new Error('Incomplete Babylon terrain upload');
      entry.geometryBytes = attributes + geometry.indices.length * (indexBuffer?.is32Bits ? 4 : 2);
      traces.push({ taskId: ++task, generation, ...trace, quads, generatedQuads: trace.quads, mergeMs: assembledAt - assemblyStartedAt,
        submittedAt, submitStartedAt, outputBytes, uploadMs: submittedAt - submitStartedAt - waitedMs, dirtyWrites, reusedMesh: reuse,
        indexBytes: indexBuffer ? (indexBuffer.is32Bits ? 4 : 2) : 0, triangles: geometry.indices.length / 3 });
    }
    check();
  } catch (error) {
    discard();
    throw error;
  } finally {
    signal.removeEventListener('abort', discard);
  }
  for (const [id, entry] of next) {
    const previous = published.get(id);
    if (entry.slot && previous?.slot) {
      previous.slot.mesh.setEnabled(false);
      unpublish(previous.slot.mesh);
      spares.set(id, previous.slot);
    } else remove(previous?.mesh);
    published.set(id, entry);
    if (entry.mesh) {
      activeIds.set(entry.mesh, id);
      entry.mesh.setEnabled(true);
    }
  }
  visibility?.invalidate();
  if (diagnostics) {
    publication = { meshes: new Set([...next.values()].flatMap(({ mesh }) => mesh ? [mesh] : [])) };
  }
  return traces;
}

function terrainPriorities(current: World) {
  const side = current.regionSide;
  const bounds = new Map(current.ids.map(id => {
    const [x, y, z] = current.origin(id);
    const box = new BoundingBox(new Vector3(x - .5, y - .5, z - .5),
      new Vector3(x + side - .5, y + side - .5, z + side - .5), Matrix.IdentityReadOnly);
    const chunk = { x: x + side * .5, z: z + side * .5, box, frame: -1, lastVisible: -Infinity,
      visible: false, near: false };
    return [id, chunk] as const;
  }));
  return (id: number, edits: ReadonlySet<number>): MeshPriority => {
    const chunk = bounds.get(id)!;
    const frame = scene.getFrameId();
    if (chunk.frame !== frame) {
      const target = camera.target, planes = scene.frustumPlanes;
      const distance = Math.max(Math.abs(chunk.x - target.x), Math.abs(chunk.z - target.z));
      chunk.visible = planes?.length ? chunk.box.isInFrustum(planes) : distance <= current.side;
      chunk.near = distance <= current.side * 2;
      chunk.frame = frame;
      if (chunk.visible) chunk.lastVisible = frame;
    }
    if (chunk.visible) return edits.has(id) ? 'visible-edit' : 'visible';
    return chunk.near || frame - chunk.lastVisible <= visibilityCooldown ? 'prefetch' : 'background';
  };
}

function terrainUpdates() {
  if (updates) return updates;
  const current = world;
  const priority = terrainPriorities(current);
  return updates = createDirtyMeshing(flush => { requestAnimationFrame(flush); },
    (ids, signal, edits) => mesher.build(current, ids, () => yieldFrame(signal), signal, id => {
      const previous = published.get(id);
      return previous && current.dirtyPlanes(id, previous.epoch);
    }, id => priority(id, edits)),
    current.isCurrent, submitMeshes);
}

function updateIds(dirty: number[]) {
  return updateMode === 'full' && dirty.length ? world.ids : dirty;
}

async function reset(fixture: Fixture, side: ChunkSide = 16, seed = 417, count = chunkIds.length, columns?: number) {
  await frame();
  const startedAt = performance.now();
  clear();
  world = makeWorld(side, fixture, seed, count, { columns, regionSide: updateMode === 'brick' ? 8 : side, trackPlanes: updateMode === 'mask' });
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
  status.textContent = `${fixture} · ${resources().meshes} meshes · ${chunks.reduce((total, chunk) => total + chunk.quads, 0).toLocaleString('en')} quads`;
  return { fixture, side, seed, generation, startedAt, worldReadyAt, acceptedAt, rendered, chunks, resources: resources(), updateMode,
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

async function setCullingMode(mode: TerrainVisibilityMode, fogEnd: number) {
  if (!visibility || !world || !gl) throw new Error('V11 needs the WebGL2 terrain benchmark');
  scene.fogMode = fogEnd > 0 ? Scene.FOGMODE_LINEAR : Scene.FOGMODE_NONE;
  scene.fogColor = new Color3(scene.clearColor.r, scene.clearColor.g, scene.clearColor.b);
  scene.fogStart = fogEnd * .55;
  scene.fogEnd = fogEnd;
  camera.maxZ = Math.max(256, Math.hypot(world.width, world.depth) * 1.5);
  visibility.setMode(mode, fogEnd, world.side * .5);
  visibility.prepare();
  return frame(true);
}

async function cullingRoute(motion: 'sprint' | 'teleport' | 'edge', steps: number, capture: boolean) {
  if (!visibility || !diagnostics || !world) throw new Error('V11 diagnostics are disabled');
  const { side, width, depth } = world, margin = side * .5;
  const positions = [];
  camera.alpha = -Math.PI / 2;
  camera.beta = 1.12;
  camera.radius = side * 1.28;
  pose(margin, margin);
  await frame(true);
  diagnostics.drain();
  for (let index = 0; index < steps; index++) {
    const t = steps === 1 ? 0 : index / (steps - 1);
    if (motion === 'sprint') {
      camera.alpha = -Math.PI / 2 + t * .85;
      pose(margin + (width - 2 * margin) * t, margin + (depth - 2 * margin) * t * .66);
    } else if (motion === 'teleport') {
      const edgeX = index % 2, edgeZ = (index >> 1) % 2;
      camera.alpha = edgeZ ? Math.PI / 2 : -Math.PI / 2;
      pose(edgeX ? width - margin : margin, edgeZ ? depth - margin : margin);
    } else {
      const phase = t * Math.PI * 4;
      camera.alpha = -Math.PI / 2 + Math.sin(phase) * .2;
      pose(width * .5 + Math.sin(phase) * side * .8, depth * .25 + Math.cos(phase) * side * 1.5);
    }
    positions.push(await frame(true, capture));
  }
  // Give the last GPU queries time to resolve without recording more samples.
  diagnostics.pause();
  try {
    for (let i = 0; i < 6; i++) await frame();
    return { motion, frames: positions, telemetry: diagnostics.drain() };
  } finally { diagnostics.resume(); }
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
    const chunks = await terrainUpdates().enqueue(updateIds(dirty), true);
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

function enqueueEdit({ points, material }: EditCommand) {
  const { edits, dirty } = material === undefined ? world.brush(points) : world.paint(points, material);
  return { edits, dirty, updated: terrainUpdates().enqueue(updateIds(dirty), true) };
}

async function edit(commands: EditCommand[], verifyEach = false) {
  await frame();
  const driveInput = diagnostics && (window as Window & { __voxkeraTerrainDriveInput?: () => Promise<void> }).__voxkeraTerrainDriveInput;
  if (driveInput) diagnostics?.armInput();
  const startedAt = performance.now();
  const dispatchedInput = driveInput?.();
  const patches = commands.map(enqueueEdit);
  const settled = await Promise.all(patches.map(patch => patch.updated));
  const chunks = settled.at(-1) ?? [];
  const acceptedAt = performance.now();
  const rendered = await frame(true);
  if (dispatchedInput) {
    await dispatchedInput;
    if (!diagnostics?.readInput()) await frame();
  }
  const dirty = [...new Set(patches.flatMap(patch => patch.dirty))].sort((a, b) => a - b);
  const meshHashes = verifyEach ? await hashChunks(dirty) : undefined;
  return { startedAt, acceptedAt, rendered, epoch: world.epoch, chunks, dirty, edits: patches.flatMap(patch => patch.edits),
    resources: resources(), input: diagnostics?.readInput(), firstVisible: chunks.length ? publication?.first : undefined,
    scheduler: terrainUpdates().status(), meshHashes };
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

function verifyGpu() {
  if (!gl) throw new Error('Terrain GPU verification needs WebGL2');
  for (const { mesh, geometry } of published.values()) {
    if (mesh && isMeshBuffers(geometry)) verifyGpuMesh(gl, mesh, geometry);
  }
  if (gl.getError() !== gl.NO_ERROR) throw new Error('Terrain WebGL error during verification');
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
  void terrainUpdates().enqueue(updateIds(dirty), true).then(() => {
    status.textContent = `Seam edits · ${world.epoch} brush strokes`;
  }, error => {
    if (error?.name !== 'AbortError') status.textContent = String(error);
  });
};

if (query.get('terrain-benchmark') === '1') {
  Object.assign(window, { __voxkeraTerrain: {
    reset, rebuild, move, brush, edit, inspect, clear, timeOrigin: performance.timeOrigin, mesherStatus: () => mesher.status(),
    ...(measureVisibility && { setCullingMode, cullingRoute }),
    updateStatus: () => updates?.status(),
    admissionStatus: () => ({ ...mesher.status().window, upload: { ...uploadStats }, uploadBudget }),
    uploadStatus: () => ({ mode: rangeGL ? 'ranges' : 'rebuild', budget: uploadBudget, ...uploadStats,
      spares: spares.size, residentBytes: [...published.values()].reduce((sum, item) => sum + (item.slot?.bytes ?? item.geometryBytes), 0)
        + [...spares.values()].reduce((sum, slot) => sum + slot.bytes, 0) }),
    verifyGpu,
    injectWorkerFaults: (count: number) => mesher.injectFaults(count),
    cancelNextUpload: () => { cancelAtUploadBoundary = true; },
    closeWorkers: () => { mesher.stopWorkers(); return mesher.status().window; },
    async aim(x: number, z: number) {
      camera.alpha = -Math.PI / 2;
      pose(x, z);
      return frame(true);
    },
    async race(first: EditCommand, second: EditCommand) {
      const earlier = enqueueEdit(first).updated;
      const later = await new Promise<ReturnType<typeof enqueueEdit>>(resolve => {
        requestAnimationFrame(() => { resolve(enqueueEdit(second)); });
      });
      const [chunks] = await Promise.all([earlier, later.updated]);
      return { chunks, epoch: world.epoch, scheduler: terrainUpdates().status() };
    },
    async raceUpload(first: EditCommand, second: EditCommand) {
      let replacement: Promise<unknown> | undefined;
      const { discardedMeshes } = uploadStats;
      interruptUpload = () => {
        // The visible meshes still contain the last committed packet at the upload boundary.
        verifyGpu();
        replacement = enqueueEdit(second).updated;
      };
      try {
        const chunks = await enqueueEdit(first).updated;
        if (!replacement) throw new Error('Terrain upload race did not cross a frame boundary');
        await replacement;
        await frame(true);
        verifyGpu();
        return { chunks, epoch: world.epoch, discardedMeshes: uploadStats.discardedMeshes - discardedMeshes,
          scheduler: terrainUpdates().status() };
      } finally { interruptUpload = undefined; }
    },
    memoryState() {
      return { ...resources(), geometryBytes: [...published.values()].reduce((total, entry) => total + entry.geometryBytes, 0) };
    },
    cpuOwnership() {
      let packetBytes = 0, arrayComponents = 0;
      for (const { geometry } of published.values()) {
        if (isMeshBuffers(geometry)) packetBytes += geometry.buffer.byteLength;
        else arrayComponents += geometry.positions.length + geometry.normals.length + geometry.colors.length +
          geometry.indices.length + geometry.materialIds.length;
      }
      return { worldVoxelBytes: world?.cells.byteLength ?? 0, published: published.size,
        packetBytes, arrayComponents, activeIds: activeIds.size, diagnosticRefs: publication?.meshes.size ?? 0 };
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
