import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Ray } from '@babylonjs/core/Culling/ray.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import source from '../../examples/asset-game/public/assets/studio-owl.json?raw';
import { createGpuTimer } from '../../examples/benchmark-support/gpu-timer.ts';
import { prepareAssets } from './assets.mjs';
import { createGrouping, updateTransforms } from './grouping.mjs';
import { calibratedFrame, visibleIds } from './camera-calibration.mjs';
import { createLayout, eligibility } from './representation.mjs';
import { applyDepthOverlap, inputTicks } from './protocol.mjs';

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
const canvas = document.getElementById('canvas');
const selection = document.getElementById('selection');
const engine = new Engine(canvas, false, { preserveDrawingBuffer: true });
const gl = canvas.getContext('webgl2');
const counters = window.__instanceGl;
if (!gl) throw new Error('H29 requires WebGL2');

function sceneResources(scene) {
  return { meshes: scene.meshes.length, geometries: scene.geometries.length, materials: scene.materials.length,
    multiMaterials: scene.multiMaterials.length, nodes: scene.transformNodes.length, glBytes: counters?.read().residentBytes ?? null };
}

function setCamera(camera, frame) {
  camera.position.set(frame.centerX, frame.centerY, frame.near - .1);
  camera.setTarget(new Vector3(frame.centerX, frame.centerY, frame.far));
  camera.minZ = .1;
  camera.maxZ = frame.far - frame.near + .1;
  camera.orthoLeft = frame.left - frame.centerX;
  camera.orthoRight = frame.right - frame.centerX;
  camera.orthoTop = frame.top - frame.centerY;
  camera.orthoBottom = frame.bottom - frame.centerY;
}

function readColor() {
  const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
  gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL color read failed');
  let binary = '';
  for (let i = 0; i < pixels.length; i += 8192) binary += String.fromCharCode(...pixels.subarray(i, i + 8192));
  return { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight, rgba: btoa(binary) };
}

function renderUniforms(scene, light) {
  return { scene: scene.getSceneUniformBuffer().getBuffer()?.underlyingResource,
    light: light._uniformBuffer.getBuffer()?.underlyingResource };
}

function measureRenderUniforms(scene, light, previous) {
  const saved = gl.getParameter(gl.UNIFORM_BUFFER_BINDING);
  try {
    return Object.fromEntries(Object.entries(renderUniforms(scene, light)).map(([owner, buffer]) => {
      if (!buffer || !gl.isBuffer(buffer)) throw new Error('Missing live ' + owner + ' uniform buffer');
      gl.bindBuffer(gl.UNIFORM_BUFFER, buffer);
      return [owner, { sameBuffer: buffer === previous[owner], bytes: gl.getBufferParameter(gl.UNIFORM_BUFFER, gl.BUFFER_SIZE) }];
    }));
  } finally { gl.bindBuffer(gl.UNIFORM_BUFFER, saved); }
}

function authorOracle(data, assets, matrices, x, y) {
  const ray = new Ray(new Vector3(x, y, -16), new Vector3(0, 0, 1), 32);
  const corners = [Vector3.Zero(), Vector3.Zero(), Vector3.Zero()];
  let nearest = null;
  for (let row = 0; row < data.count; row++) {
    const b = row * 4, radius = data.bounds[b + 3];
    if (Math.hypot(x - data.bounds[b], y - data.bounds[b + 1]) > radius) continue;
    const packet = assets.geometry(Math.floor(data.groupByRow[row] / data.materialCount));
    const transformed = new Float64Array(packet.positions.length);
    const m = matrices.subarray(row * 16, row * 16 + 16);
    for (let i = 0; i < packet.positions.length; i += 3) {
      const px = packet.positions[i], py = packet.positions[i + 1], pz = packet.positions[i + 2];
      for (let axis = 0; axis < 3; axis++) {
        transformed[i + axis] = m[axis] * px + m[axis + 4] * py + m[axis + 8] * pz + m[axis + 12];
      }
    }
    for (let i = 0; i < packet.indices.length; i += 3) {
      for (let corner = 0; corner < 3; corner++) Vector3.FromArrayToRef(transformed, packet.indices[i + corner] * 3, corners[corner]);
      const hit = ray.intersectsTriangle(...corners);
      const z = hit ? hit.distance - 16 : Infinity;
      if (z >= -16 && z <= 16 && (!nearest || z < nearest.z)) nearest = { id: data.idsByRow[row], z };
    }
  }
  return nearest;
}

function withoutId(data, matrices, id) {
  const rows = [...data.idsByRow.keys()].filter(row => data.idsByRow[row] !== id);
  const subset = { ...data, count: rows.length, idsByRow: Uint32Array.from(rows, row => data.idsByRow[row]),
    groupByRow: Uint32Array.from(rows, row => data.groupByRow[row]), zoneByRow: Uint32Array.from(rows, row => data.zoneByRow[row]),
    bounds: new Float32Array(rows.length * 4) };
  const transforms = new Float32Array(rows.length * 16);
  rows.forEach((source, row) => {
    subset.bounds.set(data.bounds.subarray(source * 4, source * 4 + 4), row * 4);
    transforms.set(matrices.subarray(source * 16, source * 16 + 16), row * 16);
  });
  return { subset, transforms };
}

async function run(spec, variant, calibration, options) {
  const data = createGrouping(spec);
  if (spec.overlap) applyDepthOverlap(data);
  const scene = new Scene(engine);
  const initial = sceneResources(scene);
  const initialPrograms = window.__h29ProgramCount?.() ?? null;
  selection.textContent = '';
  scene.clearColor = new Color4(.05, .07, .09, 1);
  const camera = new FreeCamera('view', new Vector3(0, 0, -16.1), scene);
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  const light = new HemisphericLight('matching-light', new Vector3(.3, 1, .7), scene);
  const preparedAt = performance.now();
  const assets = prepareAssets(scene, source, data);
  const sourceGeometryBytes = assets.base.positions.byteLength +
    assets.base.normals.byteLength + assets.base.colors.byteLength + assets.base.indices.byteLength;
  const blocked = eligibility(variant, data, spec, assets.base);
  if (blocked) {
    assets.dispose();
    scene.dispose();
    return { outcome: 'unsupported', reason: blocked, prepareMs: performance.now() - preparedAt, sourceGeometryBytes };
  }
  for (let i = 0; i < data.geometryCount; i++) assets.geometry(i);
  const prepareMs = performance.now() - preparedAt;
  const readyInputsBytes = sourceGeometryBytes + (data.geometryCount - 1) * (assets.base.positions.byteLength + assets.base.normals.byteLength);
  const matrices = data.matrices.slice();
  const builtAt = performance.now();
  let layout = createLayout(scene, variant, data, assets, matrices, spec.update > 0);
  let replacementAssets = null;
  const layoutBuildMs = performance.now() - builtAt;
  const timer = createGpuTimer(canvas), input = [], raw = [], work = [], issued = [];
  let depthRenderStart = 0, drawMs = 0, previousStart, lastCamera = null, firstDrawObservedMs = null;
  const recordInput = event => {
    if (!event.isTrusted || event.code !== 'KeyD' || !lastCamera) return;
    const request = issued[input.length];
    if (!request) return;
    const handledAt = performance.now();
    const x = lastCamera.centerX + .013, y = lastCamera.centerY + .017;
    const hit = layout.pick(x, y);
    const finishedAt = performance.now();
    // Selection text is a visible effect of the trusted event, followed by scene render.
    const selected = hit ? String(hit.id) : '–';
    selection.textContent = selected;
    input.push({ ...request, trusted: event.isTrusted, eventAt: event.timeStamp, handledAt, finishedAt, hit, selected });
  };
  window.addEventListener('keydown', recordInput);
  scene.onBeforeDrawPhaseObservable.add(() => { depthRenderStart = performance.now(); });
  scene.onAfterDrawPhaseObservable.add(() => { drawMs = performance.now() - depthRenderStart; });

  function render(tick, update, measured) {
    const frame = calibratedFrame(data, { ...calibration, tick }, calibration.scale);
    setCamera(camera, frame);
    lastCamera = frame;
    counters?.reset();
    const start = performance.now();
    const changed = updateTransforms(data, matrices, tick, update);
    const appliedAt = performance.now();
    const patches = layout.update(changed);
    const renderedStart = performance.now();
    drawMs = 0;
    if (options.diagnosticGpu) timer.before(measured);
    scene.render();
    if (options.diagnosticGpu) timer.after(renderedStart);
    const end = performance.now();
    for (const event of input) if (event.frameAt === undefined && selection.textContent === event.selected) event.frameAt = end;
    const intervalMs = previousStart === undefined ? null : start - previousStart;
    previousStart = start;
    const stats = counters?.read();
    if (firstDrawObservedMs === null && stats?.drawCalls > 0) firstDrawObservedMs = end - builtAt;
    return { tick, intervalMs, start, end, renderedStart, poseMs: appliedAt - start, updateMs: renderedStart - appliedAt,
      cpuRenderMs: end - renderedStart, drawPhaseMs: drawMs, changedRows: changed.length,
      dirtyUploadBytes: patches.bytes, dirtyWrites: patches.writes, ...stats };
  }

  try {
    let cold;
    for (let i = 0; i < 180; i++) {
      await nextFrame();
      const record = render(0, 0, false);
      if (scene.getActiveMeshes().length > 0 && scene.isReady()) {
        cold = { firstRenderableFrameMs: record.end - builtAt, ...record };
        break;
      }
    }
    if (!cold) throw new Error('No renderable frame after preparation');
    const oracle = [];
    if (options.oracle) {
      for (const tick of [0, Math.floor(options.frames / 2)]) {
        await nextFrame();
        render(tick, spec.update, false);
        const cameraFrame = calibratedFrame(data, { ...calibration, tick }, calibration.scale);
        const ids = visibleIds(data, cameraFrame).sort((a, b) => a - b).slice(0, 10);
        if (spec.overlap) ids.unshift(0);
        const probes = ids.map(id => {
          const row = data.rowById[id], at = row * 4;
          const x = data.bounds[at] + .013, y = data.bounds[at + 1] + .017;
          return { id, x, y, expected: authorOracle(data, assets, matrices, x, y), actual: layout.pick(x, y) };
        });
        oracle.push({ tick, visibleCount: visibleIds(data, cameraFrame).length, probes, raster: readColor() });
      }
    }
    const warmDrawStart = engine._drawCalls.current;
    for (let i = 0; i < options.warmFrames; i++) {
      await nextFrame();
      render(0, 0, false);
    }
    const babylonWarmDraws = engine._drawCalls.current - warmDrawStart;
    if (babylonWarmDraws <= 0) throw new Error('Babylon issued no warm draw commands');
    cold.firstDrawObservedMs = firstDrawObservedMs;
    if (counters && firstDrawObservedMs === null) throw new Error('No GL draw after preparation and warm-up');
    for (let tick = 0; tick < options.frames; tick++) {
      await nextFrame();
      const record = render(tick, spec.update, true);
      raw.push(record);
      if (inputTicks.includes(tick) && window.__h29Driver) {
        issued.push({ scheduledTick: tick, issuedAt: performance.now() });
        work.push(window.__h29Driver());
      }
    }
    await Promise.all(work);
    for (let i = 0; i < 3; i++) { await nextFrame(); render(options.frames, 0, false); }
    timer.stop();
    const resources = sceneResources(scene), memory = layout.memory;
    const linkedPrograms = initialPrograms === null ? null : window.__h29ProgramCount() - initialPrograms;
    let lifecycle = null, rebuildMs = null;
    if (options.oracle && spec.overlap) {
      const x = .013, y = .017, initialHit = layout.pick(x, y);
      if (!initialHit) throw new Error('Depth fixture has no initial hit');
      const removedId = initialHit.id, { subset, transforms } = withoutId(data, matrices, removedId);
      const rebuildAt = performance.now();
      layout.dispose();
      layout = createLayout(scene, variant, subset, assets, transforms);
      scene.render();
      const absent = layout.pick(x, y), expectedAbsent = authorOracle(subset, assets, transforms, x, y);
      const rebuildMs = performance.now() - rebuildAt;
      layout.dispose();
      layout = createLayout(scene, variant, data, assets, matrices);
      scene.render();
      lifecycle = { removedId, initialHit, absent, expectedAbsent, restored: layout.pick(x, y), rebuildMs };
      const restoredRaster = readColor();
      const uniformHandles = renderUniforms(scene, light);
      const replacementMaterial = data.groupByRow[data.rowById[removedId]] % data.materialCount;
      const replacements = [];
      for (const [generation, tint] of [[1, [.17, .88, .22]], [2, [.8, .13, .86]]]) {
        layout.dispose();
        layout = null;
        (replacementAssets ?? assets).dispose();
        const released = sceneResources(scene);
        const uniformBuffers = measureRenderUniforms(scene, light, uniformHandles);
        const replacementData = { ...data, materials: data.materials.map((material, id) =>
          id === replacementMaterial ? { ...material, tint } : material) };
        replacementAssets = prepareAssets(scene, source, replacementData);
        layout = createLayout(scene, variant, replacementData, replacementAssets, matrices);
        for (let i = 0; i < options.warmFrames; i++) { await nextFrame(); render(0, 0, false); }
        replacements.push({ generation, released, uniformBuffers, raster: readColor(), hit: layout.pick(x, y), tint });
      }
      lifecycle = { ...lifecycle, replacementMaterial, restoredRaster, replacements };
    } else if (variant === 'static-merge') {
      const rebuildAt = performance.now();
      layout.dispose();
      layout = createLayout(scene, variant, data, assets, matrices);
      rebuildMs = performance.now() - rebuildAt;
    }
    layout.dispose();
    layout = null;
    replacementAssets?.dispose();
    replacementAssets = null;
    assets.dispose();
    scene.dispose();
    const cleanup = sceneResources(scene);
    return { outcome: 'completed', prepareMs, layoutBuildMs, cold, raw, input, issued, memory, resources, cleanup, initial,
      sourceGeometryBytes, readyInputsBytes, sourceRadius: assets.sourceMax, babylonWarmDraws, linkedPrograms, rebuildMs, gpu: { supported: timer.supported,
        samples: timer.samples, disjoint: timer.disjoint, unresolved: timer.unresolved, saturated: timer.saturated }, oracle, lifecycle };
  } finally {
    timer.stop();
    window.removeEventListener('keydown', recordInput);
    layout?.dispose();
    if (!scene.isDisposed) { replacementAssets?.dispose(); assets.dispose(); scene.dispose(); }
  }
}

window.__h29 = { run, capabilities: () => ({ webglVersion: engine.webGLVersion,
  width: gl.drawingBufferWidth, height: gl.drawingBufferHeight, renderer: gl.getParameter(gl.RENDERER),
  timerQueries: Boolean(gl.getExtension('EXT_disjoint_timer_query_webgl2')), crossOriginIsolated,
  maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE), maxVertexAttributes: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
  maxUniformBufferBindings: gl.getParameter(gl.MAX_UNIFORM_BUFFER_BINDINGS) }) };

