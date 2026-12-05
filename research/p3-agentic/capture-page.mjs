import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createCharacterAssetTemplate } from '@voxkera/voxel-babylon';
import { readChatRecipe } from '../../examples/character/src/chat-io.ts';
import { modelDiagnosticsReport } from '../../examples/benchmark-support/model-diagnostics.ts';
import knight from '../../examples/character/public/characters/black-gold-knight.json';
import owl from '../../examples/asset-game/public/assets/studio-owl.json';

const canvas = document.querySelector('canvas');
const engine = new Engine(canvas, true, { disableWebGL2Support: false });
const scene = new Scene(engine);
const camera = new ArcRotateCamera('camera', Math.PI / 2, Math.PI / 2, 8, Vector3.Zero(), scene);
void scene.defaultMaterial;
engine.runRenderLoop(() => scene.render());
const frame = () => new Promise(resolve => scene.onAfterRenderObservable.addOnce(() => resolve(performance.now())));
const turn = () => new Promise(resolve => setTimeout(resolve, 0));
const round = value => Math.round(value * 1000) / 1000;
const compiledKnight = compile(knight);
const compiledOwl = compile(owl);

function compile(recipe) {
  const compiled = readChatRecipe(JSON.stringify(recipe));
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
  return compiled.asset;
}

async function mainTask(fault, seed, operationId, revision) {
  await frame();
  await turn();
  const longTasks = [];
  const collect = entries => {
    for (const entry of entries) longTasks.push({ start: entry.startTime, durationMs: entry.duration });
  };
  const supported = PerformanceObserver.supportedEntryTypes.includes('longtask');
  const observer = supported ? new PerformanceObserver(list => collect(list.getEntries())) : undefined;
  observer?.observe({ type: 'longtask' });
  const controller = new AbortController();
  let input;
  window.addEventListener('keydown', event => {
    if (!event.isTrusted || event.code !== 'KeyD' || input) return;
    input = { at: event.timeStamp, handledAt: performance.now() };
    camera.alpha += .01;
    void frame().then(at => { input.renderedAt = at; });
  }, { signal: controller.signal });
  const count = 4 + seed % 3;
  const templates = [];
  let acceptedAt, readyAt, startedAt, checksum = 0;
  try {
    startedAt = performance.now();
    const sent = window.p3DriveInput();
    for (let index = 0; index < count; index++) {
      if (index && !fault) await frame();
      const template = createCharacterAssetTemplate(scene, compiledKnight);
      templates.push(template);
      checksum += template.geometryCount;
    }
    acceptedAt = performance.now();
    await sent;
    readyAt = await frame();
    await turn();
    if (observer) collect(observer.takeRecords());
    if (!input?.renderedAt || input.at < startedAt || input.at > acceptedAt) throw new Error('Unpaired trusted input');
  } finally {
    controller.abort();
    observer?.disconnect();
    templates.forEach(template => template.dispose());
  }
  const report = modelDiagnosticsReport(operationId, revision, {
    batch: 'unique', count, pipeline: 'sync', timeOrigin: performance.timeOrigin, outcome: 'completed',
    startedAt, acceptedAt, readyAt, settledAt: performance.now(), requestedInputPhase: 'start', observedInputPhase: 'start',
    load: { input, longTasks: longTasks.filter(task => task.start < acceptedAt && task.start + task.durationMs >= startedAt),
      longTasksSupported: supported }, jobs: [],
  });
  return { report, checksum };
}

function resources(fault, seed) {
  const counts = () => ({ meshes: scene.meshes.length, geometries: scene.geometries.length });
  const before = counts();
  let checksum = 0;
  const retained = [];
  for (let index = 0; index < 3 + seed % 3; index++) {
    const template = createCharacterAssetTemplate(scene, compiledOwl);
    const instance = template.instantiate();
    checksum += template.geometryCount;
    const release = () => { instance.dispose(); template.dispose(); };
    if (fault) retained.push(release);
    else release();
  }
  const after = counts();
  retained.forEach(release => release());
  const repaired = counts();
  return { checksum, restored: before.meshes === repaired.meshes && before.geometries === repaired.geometries,
    meshesAfterCleanup: after.meshes - before.meshes, geometriesAfterCleanup: after.geometries - before.geometries };
}

function upload(fault, seed) {
  const gl = canvas.getContext('webgl2');
  if (!gl) throw new Error('WebGL2 is required for the upload control');
  const previous = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
  const buffer = gl.createBuffer();
  let calls = 0, bytes = 0;
  const payload = new Uint8Array(32_768 * (1 + seed % 3)).fill(seed % 251);
  try {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, payload.byteLength, gl.DYNAMIC_DRAW);
    for (let index = 0; index < (fault ? 9 + seed % 4 : 1); index++) {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, payload);
      calls++;
      bytes += payload.byteLength;
    }
    const received = new Uint8Array(payload.length);
    gl.getBufferSubData(gl.ARRAY_BUFFER, 0, received);
    if (gl.getError() !== gl.NO_ERROR || received.some((value, index) => value !== payload[index])) throw new Error('Upload did not round-trip');
    return { calls, bytes, distinctPayloadBytes: payload.byteLength, checksum: received[0] * received.length };
  } finally {
    gl.bindBuffer(gl.ARRAY_BUFFER, previous);
    gl.deleteBuffer(buffer);
  }
}

function allocation(fault, seed) {
  const length = 65_536 * (1 + seed % 2);
  let buffers = 0, bytes = 0, checksum = 0;
  const allocate = () => {
    const buffer = new Float32Array(length);
    buffers++;
    bytes += buffer.byteLength;
    return buffer;
  };
  const shared = fault ? undefined : allocate();
  for (let index = 0; index < 60 + seed % 10; index++) {
    const scratch = shared ?? allocate();
    scratch.fill(index + seed);
    checksum += scratch[index];
  }
  return { buffers, bytes, checksum };
}

function startWorker() {
  const worker = new Worker(new URL('./capture-worker.mjs', import.meta.url), { type: 'module' });
  return {
    async work(id, bytes, seed) {
      return new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => data.id === id ? resolve(data.buffer) : reject(new Error('Worker order mismatch'));
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage({ id, bytes, seed });
      });
    },
    close: () => worker.terminate(),
  };
}

async function queue(worker, fault, seed) {
  const count = 8 + seed % 4;
  const firstAt = performance.now();
  const pending = [0];
  let overtakes = 0, oldestWaitMs = 0, checksum = 0, firstStarted = false;
  for (let step = 0; step < count; step++) {
    if (step < count - 1) pending.push(step + 1);
    const id = fault ? pending.pop() : pending.shift();
    if (id === 0) {
      oldestWaitMs = performance.now() - firstAt;
      firstStarted = true;
    } else if (!firstStarted) overtakes++;
    const buffer = await worker.work(id, 8192, seed);
    checksum += buffer[0];
    await frame();
  }
  return { jobs: count, overtakes, oldestWaitMs: round(oldestWaitMs), checksum };
}

async function publication(worker, fault, seed) {
  const prepared = [];
  let bytes = 0, peakBytes = 0, peakCount = 0, longestWaitMs = 0, checksum = 0;
  async function publish() {
    await frame();
    const { buffer, readyAt } = prepared.shift();
    bytes -= buffer.byteLength;
    longestWaitMs = Math.max(longestWaitMs, performance.now() - readyAt);
    checksum += buffer[0];
  }
  const count = 8 + seed % 4;
  for (let id = 0; id < count; id++) {
    const buffer = await worker.work(id, 65_536 * (1 + seed % 3), seed);
    prepared.push({ buffer, readyAt: performance.now() });
    bytes += buffer.byteLength;
    peakCount = Math.max(peakCount, prepared.length);
    peakBytes = Math.max(peakBytes, bytes);
    if (!fault) await publish();
  }
  while (prepared.length) await publish();
  return { peakCount, peakBytes, longestWaitMs: round(longestWaitMs), checksum };
}

window.p3Capture = async ({ scenario, variant, seed, id, revision }) => {
  const fault = family => variant === 'incident' && scenario === family;
  await frame();
  // Warm the actual template code before opening the measured window.
  createCharacterAssetTemplate(scene, compiledKnight).dispose();
  await frame();
  const started = performance.now();
  const main = await mainTask(fault('main'), seed, `${id}-${variant}`, revision);
  const owned = resources(fault('resources'), seed);
  const gpu = upload(fault('upload'), seed);
  const scratch = allocation(fault('allocation'), seed);
  const worker = startWorker();
  let scheduling, ready;
  try {
    scheduling = await queue(worker, fault('queue'), seed);
    ready = await publication(worker, fault('prepared'), seed);
  } finally { worker.close(); }
  const { report } = main;
  const value = metric => metric.status === 'measured' ? round(metric.value) : null;
  return {
    report: {
      version: 1, operationId: report.operationId, clock: report.clock,
      overview: { operationMs: round(performance.now() - started), inputToFrameMs: value(report.input.inputToFrameMs),
        completedJobs: scheduling.jobs * 2 },
      input: { handlerWaitMs: value(report.input.handlerWaitMs),
        longestTaskMs: report.longTasks.status === 'measured' ? Math.max(0, ...report.longTasks.value.map(task => task.durationMs)) : null },
      ownership: { meshesAfterCleanup: owned.meshesAfterCleanup, geometriesAfterCleanup: owned.geometriesAfterCleanup },
      upload: { calls: gpu.calls, bytes: gpu.bytes, distinctPayloadBytes: gpu.distinctPayloadBytes },
      scheduling: { overtakes: scheduling.overtakes, oldestWaitMs: scheduling.oldestWaitMs },
      allocation: { buffers: scratch.buffers, bytes: scratch.bytes },
      publication: { peakCount: ready.peakCount, peakBytes: ready.peakBytes, longestWaitMs: ready.longestWaitMs },
    },
    reference: { engineInput: report.input, longTasks: report.longTasks, timeline: report.timeline,
      checksum: [main.checksum, owned.checksum, gpu.checksum, scratch.checksum, scheduling.checksum, ready.checksum],
      sceneRestored: owned.restored },
  };
};
