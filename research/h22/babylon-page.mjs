import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Plane } from '@babylonjs/core/Maths/math.plane.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Scene } from '@babylonjs/core/scene.js';

const canvas = document.querySelector('#scene');
const clock = () => performance.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clear = [17, 19, 23, 255];
const markerColor = [250, 230, 29, 255];
const bounds = { left: -5, right: 5, bottom: -3, top: 3 };
const clipSlots = ['clipPlane', 'clipPlane2', 'clipPlane3', 'clipPlane4', 'clipPlane5', 'clipPlane6'];
const tileColor = id => [32 + (id * 73) % 192, 32 + (id * 101) % 192, 32 + (id * 131) % 192, 255];

function material(scene, name, rgba, mask) {
  const instance = new StandardMaterial(name, scene);
  instance.disableLighting = true;
  instance.diffuseColor.setAll(0);
  instance.specularColor.setAll(0);
  instance.emissiveColor.set(rgba[0] / 255, rgba[1] / 255, rgba[2] / 255);
  for (const [index, slot] of clipSlots.entries()) {
    if (mask & (1 << index)) instance[slot] = new Plane(0, 0, 1, -100);
  }
  return instance;
}

function createFixture(size, family) {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: true });
  const scene = new Scene(engine);
  const camera = new FreeCamera('view', new Vector3(0, 0, -15), scene);
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.orthoLeft = bounds.left;
  camera.orthoRight = bounds.right;
  camera.orthoBottom = bounds.bottom;
  camera.orthoTop = bounds.top;
  scene.activeCamera = camera;
  scene.clearColor = new Color4(clear[0] / 255, clear[1] / 255, clear[2] / 255, 1);
  scene.imageProcessingConfiguration.isEnabled = false;
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogStart = 100;
  scene.fogEnd = 200;

  const marker = CreateBox('input-marker', { width: .3, height: .3, depth: .1 }, scene);
  marker.position.set(-4.3, -2.7, 0);
  marker.material = material(scene, 'marker', markerColor, 0);
  marker.applyFog = true;
  const columns = Math.ceil(Math.sqrt(size * 1.65));
  const rows = Math.ceil(size / columns);
  const width = 9.6 / columns;
  const height = 4.9 / rows;
  const tiles = Array.from({ length: size }, (_, id) => {
    const mesh = CreateBox('tile-' + id, { width: .8 * width, height: .8 * height, depth: .3 }, scene);
    const color = tileColor(id);
    const mask = family === 'unique' ? id + 1 : 0;
    mesh.position.set(-4.8 + (id % columns + .5) * width, 2.45 - (Math.floor(id / columns) + .5) * height, 0);
    mesh.material = material(scene, 'material-' + id, color, mask);
    mesh.applyFog = false;
    mesh.setEnabled(false);
    return { id, mesh, color, mask, preparedEffects: new Set() };
  });
  const gl = canvas.getContext('webgl2');
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  const support = {
    version: engine.webGLVersion,
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
    parallelShaderCompile: Boolean(gl?.getExtension('KHR_parallel_shader_compile')),
  };
  return { engine, scene, gl, marker, tiles, support, dispose() { scene.dispose(); engine.dispose(); } };
}

function observeEffects(tiles) {
  const seen = new WeakMap();
  const records = [];
  function track(effect, origin) {
    const known = seen.get(effect);
    if (known) return known;
    const record = { id: records.length + 1, effect, firstObservedAt: clock(), origin };
    seen.set(effect, record);
    records.push(record);
    effect.onCompileObservable.addOnce(() => {
      record.readyAt ??= clock();
      record.readyEvidence ??= 'effect-compile-observable';
    });
    return record;
  }
  for (const tile of tiles) {
    tile.mesh.material.onEffectCreatedObservable.add(({ effect, subMesh }) => {
      const preparing = subMesh !== tile.mesh.subMeshes[0];
      const record = track(effect, preparing ? 'prepare-submesh' : 'render-submesh');
      if (preparing) tile.preparedEffects.add(record.id);
    });
  }
  return {
    drawn(effect) {
      const record = track(effect, 'draw-observed');
      record.readyAt ??= clock();
      record.readyEvidence ??= 'draw-observed';
      return record;
    },
    stats() {
      return records.map(({ effect, ...record }) => ({ ...record, key: effect.key,
        defines: effect.defines.split('\n').filter(line => /^#define (CLIPPLANE|FOG)/.test(line)),
      }));
    },
  };
}

function preparation(limit) {
  const cache = new Map(), queue = [];
  let running = 0, peak = 0, started = 0;
  function pump() {
    while (running < limit && queue.length) {
      const job = queue.shift();
      running++;
      started++;
      peak = Math.max(peak, running);
      job.startAt = clock();
      void job.tile.mesh.material.forceCompilationAsync(job.tile.mesh)
        .then(() => { job.readyAt = clock(); job.resolve(job); }, job.reject)
        .finally(() => { running--; pump(); });
    }
  }
  return {
    request(tile, demand) {
      const existing = cache.get(tile.id);
      if (existing) {
        const index = queue.indexOf(existing);
        if (demand && index !== -1) queue.unshift(...queue.splice(index, 1));
        return existing.promise;
      }
      const job = { tile, queuedAt: clock() };
      job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
      cache.set(tile.id, job);
      if (demand) queue.unshift(job);
      else queue.push(job);
      pump();
      return job.promise;
    },
    stats: () => ({ started, peak, running, queued: queue.length }),
  };
}

function makeLoop(fixture, effectTrace, errors) {
  const { scene, marker, tiles } = fixture;
  const samples = [], inputs = [];
  const inputQueue = [];
  let phase, raf, previous, current = new Map(), markerDrawn = false;
  let running = true;
  const requested = [];

  marker.onAfterRenderObservable.add(() => { markerDrawn = true; });
  for (const tile of tiles) {
    tile.mesh.onAfterRenderObservable.add(() => {
      const row = current.get(tile.id);
      if (!row || row.drawSubmitAt !== undefined || row.drawObservedAt !== undefined) return;
      const effect = tile.mesh.subMeshes[0].effect;
      if (!effect) return;
      const record = effectTrace.drawn(effect);
      row.effectId = record.id;
      row.readyAt = record.readyAt;
      row.readyEvidence = record.readyEvidence;
      row.drawObservedAt = clock();
      requested.push(row);
    });
  }

  function key(event) {
    if (!event.isTrusted || event.repeat || !['KeyA', 'KeyD'].includes(event.code)) return;
    const left = event.code === 'KeyA';
    marker.position.x = left ? -4.3 : -3.4;
    inputQueue.push({ phase, code: event.code, eventAt: event.timeStamp, handlerAt: clock(), x: marker.position.x });
  }

  function frame(at) {
    if (!running) return;
    try {
      const start = clock();
      markerDrawn = false;
      scene.render();
      const submitted = clock();
      for (const row of requested.splice(0)) row.drawSubmitAt = submitted;
      for (const sample of inputQueue.splice(0)) {
        const observed = markerDrawn && sample.x === marker.position.x;
        inputs.push({ ...sample, markerObserved: observed, drawSubmitAt: observed ? submitted : null });
      }
      samples.push({ phase, at, intervalMs: previous === undefined ? null : at - previous, renderMs: submitted - start });
      previous = at;
    } catch (error) {
      errors.push(String(error));
      return;
    }
    raf = requestAnimationFrame(frame);
  }
  window.addEventListener('keydown', key);
  raf = requestAnimationFrame(frame);
  return {
    samples, inputs,
    nextPhase(value) {
      for (const tile of tiles) tile.mesh.setEnabled(false);
      current = new Map();
      previous = undefined;
      phase = value;
      window.h22BabylonPhase = value;
      return current;
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', key);
    },
  };
}

async function replay(groups, loop, start, phase, settings, errors, reveal) {
  const current = loop.nextPhase(phase);
  for (const [index, group] of groups.entries()) {
    const plannedAt = start + settings.cadenceMs * index;
    await sleep(Math.max(0, plannedAt - clock()));
    for (const tile of group) {
      const row = { id: tile.id, requestAt: clock(), plannedAt };
      current.set(tile.id, row);
      void reveal(tile, row).catch(error => errors.push(String(error)));
    }
  }
  const deadline = clock() + 10_000;
  do {
    if (errors.length) break;
    await sleep(20);
  } while ([...current.values()].some(row => row.drawSubmitAt === undefined) && clock() < deadline);
  await sleep(Math.max(0, start + settings.dwellMs - clock()));
  const visible = [...current.values()];
  if (visible.some(row => row.drawSubmitAt === undefined)) errors.push('Expected material draw missing');
  return visible;
}

function sample(data, width, height, position) {
  const x = Math.floor((position.x - bounds.left) * width / (bounds.right - bounds.left));
  const y = Math.floor((position.y - bounds.bottom) * height / (bounds.top - bounds.bottom));
  const offset = (y * width + x) * 4;
  return Array.from(data.subarray(offset, offset + 4));
}

const equalColor = (actual, expected) => actual.length === 4 &&
  expected.every((value, index) => Math.abs(actual[index] - value) <= 1);

async function pixelAudit(fixture, groups) {
  const { engine, scene, tiles, marker } = fixture;
  const width = engine.getRenderWidth();
  const height = engine.getRenderHeight();
  const visible = new Set();
  const mismatches = [];
  const checkpoints = [];
  let checked = 0;
  for (const tile of tiles) tile.mesh.setEnabled(false);
  for (const group of groups) {
    for (const tile of group) {
      visible.add(tile.id);
      tile.mesh.setEnabled(true);
    }
    scene.render();
    const data = await engine.readPixels(0, 0, width, height);
    for (const tile of tiles) {
      const actual = sample(data, width, height, tile.mesh.position);
      const expected = visible.has(tile.id) ? tile.color : clear;
      if (!equalColor(actual, expected)) mismatches.push({ visible: [...visible], id: tile.id, actual, expected });
      checked++;
    }
    const activeMarker = sample(data, width, height, marker.position);
    if (!equalColor(activeMarker, markerColor)) mismatches.push({ marker: true, actual: activeMarker, expected: markerColor });
    checked++;
    checkpoints.push({ visible: visible.size, hidden: tiles.length - visible.size });
  }
  return { checked, checkpoints, mismatches };
}

window.runH22Babylon = async function runH22Babylon(settings) {
  const { mode, size, family } = settings;
  window.h22BabylonPhase = 'setup';
  let fixture, loop;
  try {
    const start = clock();
    fixture = createFixture(size, family);
    if (!fixture.gl || fixture.support.version !== 2) {
      return { outcome: 'unsupported', support: fixture.support, reason: 'Stock engine did not select WebGL2' };
    }
    const { engine, scene, marker, tiles, support } = fixture;
    const geometryReadyAt = clock();
    const errors = [];
    engine.onContextLostObservable.add(() => errors.push('WebGL context lost during trial'));
    for (const tile of tiles) tile.mesh.material.onError = (_effect, reason) => errors.push(reason);
    const effects = observeEffects(tiles);
    await marker.material.forceCompilationAsync(marker);
    scene.render();
    const bootAt = clock();
    const prepare = preparation(settings.concurrency);
    const eager = mode === 'eager-async';
    const jobs = eager ? tiles.map(tile => prepare.request(tile, false)) : [];
    await Promise.all(jobs);
    const startupAt = clock();
    loop = makeLoop(fixture, effects, errors);
    const groups = Array.from({ length: Math.min(4, tiles.length) }, () => []);
    tiles.forEach((tile, index) => groups[Math.floor(index * groups.length / tiles.length)].push(tile));

    const reveal = async (tile, row) => {
      if (mode !== 'lazy-stock') {
        const job = await prepare.request(tile, true);
        row.prepareStartAt = job.startAt;
        row.prepareReadyAt = job.readyAt;
        row.prepareAvailableAt = clock();
      }
      tile.mesh.setEnabled(true);
      row.enabledAt = clock();
    };

    const cold = replay(groups, loop, clock(), 'cold', settings, errors, reveal);
    if (mode === 'bounded-async') {
      for (const tile of tiles) jobs.push(prepare.request(tile, false).catch(error => errors.push(String(error))));
    }
    const coldTimeline = await cold;
    await Promise.all(jobs);
    const warmTimeline = await replay(groups, loop, clock(), 'warm', settings, errors, reveal);
    loop.stop();

    const expectedEffects = family === 'unique' ? size : 1;
    const coldIds = coldTimeline.map(row => row.effectId);
    const warmIds = warmTimeline.map(row => row.effectId);
    const stats = effects.stats();
    const observed = stats.filter(record => coldIds.includes(record.id));
    if (new Set(coldIds).size !== expectedEffects || observed.length !== expectedEffects) {
      errors.push('Effect object cardinality disagreed with the cold descriptor workload');
    }
    if (!coldIds.every((id, index) => id !== undefined && id === warmIds[index])) {
      errors.push('Warm draw did not reuse the object observed in the cold draw');
    }
    for (const [index, row] of coldTimeline.entries()) {
      if (mode !== 'lazy-stock' && !tiles[index].preparedEffects.has(row.effectId)) {
        errors.push('Published effect identity did not match the observed material effect');
      }
    }
    for (const [index, row] of coldTimeline.entries()) {
      const expected = clipSlots.filter((_, bit) => tiles[index].mask & (1 << bit)).map(name => '#define ' + name.toUpperCase());
      const actual = observed.find(item => item.id === row.effectId)?.defines;
      if (!actual || actual.length !== expected.length || !expected.every(define => actual.includes(define))) {
        errors.push('Rendered effect defines disagree with the intended material signature');
      }
    }
    const proof = await pixelAudit(fixture, groups);
    const passed = !proof.mismatches.length && !errors.length;
    return {
      outcome: passed ? 'completed' : 'failed', support, crossOriginIsolated, dpr: devicePixelRatio,
      setup: { geometryMs: geometryReadyAt - start, baseEffectMs: bootAt - geometryReadyAt,
        startupMs: startupAt - start, extraPrewarmMs: startupAt - bootAt },
      timings: { cold: coldTimeline, warm: warmTimeline, frames: loop.samples, inputs: loop.inputs },
      effects: stats, preparation: prepare.stats(), correctness: {
        passed, expectedEffects, firstDrawEffects: new Set(coldIds).size, ...proof, errors,
      },
    };
  } finally {
    loop?.stop();
    fixture?.dispose();
    window.h22BabylonPhase = 'done';
  }
};

async function waitEvent(observer, label) {
  let timer;
  try {
    return await Promise.race([
      new Promise(resolve => observer.addOnce(resolve)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + ' timed out')), 5000); }),
    ]);
  } finally { clearTimeout(timer); }
}

window.h22BabylonLoseContext = async () => {
  let fixture;
  try {
    fixture = createFixture(1, 'unique');
    const { engine, scene, gl, marker, tiles, support } = fixture;
    const extension = gl?.getExtension('WEBGL_lose_context');
    if (!extension) return { outcome: 'unsupported', support, reason: 'WEBGL_lose_context unavailable' };
    await marker.material.forceCompilationAsync(marker);
    const tile = tiles[0];
    tile.mesh.setEnabled(true);
    await tile.mesh.material.forceCompilationAsync(tile.mesh);
    scene.render();
    const before = await pixelAudit(fixture, [tiles]);
    const old = tile.mesh.subMeshes[0].effect;
    const lost = waitEvent(engine.onContextLostObservable, 'context loss');
    extension.loseContext();
    await lost;
    const wasLost = gl.isContextLost();
    // Let the browser finish dispatching the cancelable loss event before requesting restoration.
    await sleep(100);
    const restored = waitEvent(engine.onContextRestoredObservable, 'context restoration');
    extension.restoreContext();
    await restored;
    await tile.mesh.material.forceCompilationAsync(tile.mesh);
    const after = await pixelAudit(fixture, [tiles]);
    const afterEffect = tile.mesh.subMeshes[0].effect;
    const passed = wasLost && !gl.isContextLost() && old.key === afterEffect.key &&
      !before.mismatches.length && !after.mismatches.length;
    return { outcome: passed ? 'completed' : 'failed', support, crossOriginIsolated, dpr: devicePixelRatio, wasLost, pixelsBefore: before, pixelsAfter: after,
      restoredSameEffectObject: old === afterEffect, restoredSameEffectKey: old.key === afterEffect.key };
  } finally { fixture?.dispose(); }
};
