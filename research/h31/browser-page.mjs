import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createRuntimeModelPipeline, getCharacterTemplateFootprint, collectRigMeshes, RuntimeModelQuotaError } from '@voxkera/voxel-babylon';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import knight from '../../examples/character/public/characters/black-gold-knight.json?raw';
import owl from '../../examples/asset-game/public/assets/studio-owl.json?raw';
import { AdmissionQueue, ReadyLeases } from './admission.mjs';
import { browserAdmission as limits, engineDefaults } from './fixtures.mjs';

const encoder = new TextEncoder();
const canvas = document.getElementById('canvas');
const engine = new Engine(canvas, false);
const scene = new Scene(engine);
const camera = new FreeCamera('view', new Vector3(4, 2.4, -7), scene);
camera.setTarget(new Vector3(0, .6, 0));
new HemisphericLight('fill', Vector3.Up(), scene);
const indicator = CreateBox('input-marker', { size: .24 }, scene);
indicator.position.set(1, .2, 1);
const render = () => scene.render();
engine.runRenderLoop(render);
const nextFrame = () => new Promise(resolve => scene.onAfterRenderObservable.addOnce(() => resolve(performance.now())));
const hold = ms => new Promise(resolve => setTimeout(resolve, ms));
const canonical = loadCharacterRecipe(knight);
if (!canonical.ok) throw new Error('Invalid H27 Knight fixture');
const source = [owl, JSON.stringify(canonical.recipe)];
for (let index = 1; index < 16; index++) {
  const recipe = structuredClone(canonical.recipe);
  recipe.id = 'knight-variant-' + String(index).padStart(2, '0');
  recipe.palette.find(entry => entry.id === 'armor').color[0] = (14 + index) / 100;
  source.push(JSON.stringify(recipe));
}
const bytes = source.map(text => encoder.encode(text));
const assetIds = source.map(text => JSON.parse(text).id);
let pipeline, calibration = [];
let tracking, cleanup;
let lastFrameAt = null;

window.addEventListener('keydown', event => {
  if (!tracking || !event.isTrusted || event.code !== 'KeyD') return;
  const target = indicator.position.x > 0 ? -1 : 1;
  indicator.position.x = target;
  tracking.inputs.push({ eventAt: event.timeStamp, handlerAt: performance.now(), target, duringWork: tracking.hasWork() });
});
scene.onAfterRenderObservable.add(() => {
  const now = performance.now(), previous = lastFrameAt;
  lastFrameAt = now;
  if (!tracking) return;
  tracking.frameBoundaries.push({ from: previous, to: now });
  const latest = tracking.inputs.at(-1);
  if (latest && latest.frameAt === undefined && indicator.position.x === latest.target) latest.frameAt = now;
  if (tracking.settledAt === undefined) tracking.sample();
});

function shapeOf(instance) {
  const meshes = collectRigMeshes(instance.root);
  return { meshes: meshes.length, vertices: meshes.reduce((sum, mesh) => sum + mesh.getTotalVertices(), 0),
    indices: meshes.reduce((sum, mesh) => sum + mesh.getTotalIndices(), 0) };
}

function teardown() {
  if (cleanup) return cleanup;
  pipeline?.dispose();
  engine.stopRenderLoop(render);
  scene.dispose();
  engine.dispose();
  cleanup = { pipeline: pipeline?.status(), meshes: scene.meshes.length, materials: scene.materials.length,
    transformNodes: scene.transformNodes.length, sceneDisposed: scene.isDisposed };
  return cleanup;
}

async function prepare() {
  if (pipeline) return calibration;
  pipeline = createRuntimeModelPipeline(scene, engineDefaults);
  // One representative from each predeclared class. The same frozen size plan
  // is used for all 16 color-only Knight variants, across all four policies.
  for (const index of [0, 1]) {
    const result = await pipeline.create(bytes[index]);
    const geometry = getCharacterTemplateFootprint(result.template);
    const { instances } = await pipeline.instantiateBatch(result.template, [{}]);
    calibration.push({ packet: result.timings.outputBytes, gpu: geometry.geometryBytes, shape: shapeOf(instances[0]) });
    instances[0].dispose();
    result.template.dispose();
  }
  await nextFrame();
  return calibration;
}

async function replay(policy, spec, trace) {
  await prepare();
  if (tracking) throw new Error('Already running');
  const actual = policy === 'actual', isMulti = policy === 'multi-resource';
  const queue = new AdmissionQueue(policy, limits);
  const ready = new ReadyLeases(isMulti ? limits.readySlots : Infinity, isMulti ? limits.readyBytes : Infinity);
  const jobs = new Map(), owners = new Map(), preparedTemplates = new Map(), packets = [];
  const events = [], frameBoundaries = [], inputs = [];
  const peak = { accountedBytes: 0, queuedSourceBytes: 0, preparedPacketBytes: 0, ownedGeometryBytes: 0,
    pendingTemplateGeometryBytes: 0, readySpawnBytes: 0, plannedBytes: 0, overcommitBytes: 0 };
  const started = performance.now();
  const burstEnd = (spec.initialMs ?? 180) + (spec.burstMs ?? 200);
  const inputWindowMs = burstEnd + (spec.steadyMs ?? 470);
  let generation = 0, unsettled = 0, offerDone = false, finishRun, overcommitDurationMs = 0;
  let previousMemory = null, overcommitCount = 0, recoveryMs = null;
  let markInputDone;
  const inputDone = new Promise(resolve => { markInputDone = resolve; });
  const drained = new Promise(resolve => { finishRun = resolve; });
  const point = () => performance.now() - started;
  const emit = (kind, job, extra = {}) => events.push({ kind, at: point(), jobId: job?.id ?? null,
    generation: job?.generation ?? generation, priority: job?.priority ?? null, required: job?.required ?? false,
    stage: 'instance-spawn', ...extra });
  const liveGeometry = () => [...preparedTemplates.values(), ...owners.values()].reduce((sum, item) => sum + item.size, 0);
  const ownedGeometry = () => [...owners.values()].reduce((sum, item) => sum + item.size, 0);
  function sample() {
    const now = point(), status = pipeline.status();
    const localGeometry = liveGeometry(), readySpawnBytes = ready.bytes;
    const accounted = status.sourceBytes + status.preparedBytes + localGeometry + readySpawnBytes;
    const m = { accountedBytes: accounted, queuedSourceBytes: status.sourceBytes, preparedPacketBytes: status.preparedBytes,
      ownedGeometryBytes: ownedGeometry(), pendingTemplateGeometryBytes: localGeometry - ownedGeometry(),
      readySpawnBytes, plannedBytes: queue.status().peakReserved,
      overcommitBytes: Math.max(0, accounted - limits.totalBytes) };
    for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], m[key]);
    if (previousMemory?.over) overcommitDurationMs += now - previousMemory.at;
    if (m.overcommitBytes && !previousMemory?.over) overcommitCount++;
    previousMemory = { at: now, over: Boolean(m.overcommitBytes) };
    if (recoveryMs === null && now >= burstEnd && status.waiting === 0 && queue.waiting.length === 0) {
      recoveryMs = now - burstEnd;
    }
  }
  tracking = { frameBoundaries, inputs, sample, markInputDone, hasWork: () => unsettled > 0 };

  function maybeDone() {
    if (offerDone && jobs.size === trace.length && [...jobs.values()].every(item => item.terminal) && owners.size === 0) finishRun();
  }

  function terminal(job, outcome, reason) {
    if (job.terminal) throw new Error('Double terminal for ' + job.id);
    if (queue.active.has(job.id)) {
      queue.release(job.id);
      emit('reservation_released', job);
    }
    job.terminal = outcome;
    unsettled--;
    emit(outcome, job, { reason, ...(job.shapeProof && outcome === 'published' ? { shape: job.shapeProof } : {}) });
    sample();
    maybeDone();
    pump();
  }

  function dropReady(job, reason) {
    if (ready.holders.has(job.id)) emit('lease_released', job, { ...ready.release(job.id), reason });
  }

  function retire(job) {
    const item = owners.get(job.id);
    if (!item) return;
    clearTimeout(item.timer);
    item.instance.dispose();
    item.template.dispose();
    owners.delete(job.id);
    if (!actual) queue.releaseOwned({ gpu: ownedGeometry() });
    emit('owner_released', job, { leaseId: job.id + ':actor', freedBytes: item.size });
    sample();
    maybeDone();
    pump();
  }

  async function start(job) {
    const signal = job.controller.signal;
    let item, instance;
    let phase = 'compute';
    try {
      emit('compute_started', job);
      const returned = await pipeline.create(bytes[job.source], { signal });
      emit('compute_settled', job);
      phase = null;
      const measured = returned.timings;
      const size = getCharacterTemplateFootprint(returned.template).geometryBytes;
      item = { template: returned.template, size };
      preparedTemplates.set(job.id, item);
      if (returned.id !== assetIds[job.source] || size <= 0 || measured.geometryBytes <= 0) throw new Error('Worker returned wrong template');
      packets.push({ jobId: job.id, offeredAt: job.offeredAt, desiredAt: job.at,
        workerDispatchedAt: measured.dispatchedAt - performance.timeOrigin - started,
        workerPreparedAt: measured.preparedAt - performance.timeOrigin - started, preparedPacketBytes: measured.outputBytes,
        preparationGeometryBytes: measured.geometryBytes, metadataBytes: measured.metadataBytes,
        ownedGeometryBytes: size, sourceBytes: measured.inputBytes, engineQueueMs: measured.queueMs,
        transportMs: measured.transportMs, templatePublishWaitMs: measured.publishWaitMs, compileMs: measured.compileMs,
        meshMs: measured.meshMs, submitMs: measured.submitMs });
      sample();
      signal.throwIfAborted();
      if (!actual && !queue.adjust(job.id, { gpu: size })) {
        job.overflow = 'actual-over-budget';
        emit('ready_rejected', job, { leaseId: job.id + ':spawn', reason: job.overflow });
        return;
      }
      const spawn = { position: [(job.source % 5 - 2) * .35, 0, job.source % 3 * .15] };
      const readyBytes = encoder.encode(JSON.stringify(spawn)).byteLength, leaseId = job.id + ':spawn';
      const accepted = ready.acquire(job.id, leaseId, readyBytes);
      if (!accepted.accepted) {
        job.overflow = 'ready-capacity';
        emit('ready_rejected', job, { leaseId, reason: job.overflow, readyBytes });
        return;
      }
      emit('ready_accepted', job, { leaseId, readyBytes, chargedBytes: accepted.chargedBytes });
      sample();
      if (spec.consumerDelayMs) await hold(spec.consumerDelayMs);
      signal.throwIfAborted();
      if (job.generation !== generation) throw new Error('Stale prepared template reached publication');
      emit('publish_started', job, { leaseId });
      phase = 'publish';
      ({ instances: [instance] } = await pipeline.instantiateBatch(item.template, [spawn], signal));
      job.pendingInstance = instance;
      signal.throwIfAborted();
      await nextFrame();
      emit('publish_settled', job);
      phase = null;
      signal.throwIfAborted();
      const shape = shapeOf(instance), reference = calibration[job.source === 0 ? 0 : 1].shape;
      if (Object.keys(reference).some(key => shape[key] !== reference[key])) throw new Error('Published mesh shape mismatch');
      job.shapeProof = shape;
      if (!actual && !queue.transfer(job.id, { gpu: ownedGeometry() + size })) {
        job.overflow = 'scene-over-budget';
        return;
      }
      dropReady(job, 'transferred-to-scene');
      if (!actual) emit('reservation_released', job, { reason: 'transferred-to-scene' });
      preparedTemplates.delete(job.id);
      owners.set(job.id, { ...item, instance, timer: setTimeout(() => retire(job), limits.keepOwnedMs) });
      job.pendingInstance = undefined;
      item = instance = undefined;
      terminal(job, 'published', null);
    } catch (error) {
      if (phase) emit(phase === 'compute' ? 'compute_settled' : 'publish_settled', job);
      if (signal.aborted) job.abortReason = job.controller.signal.reason.message;
      else if (error instanceof RuntimeModelQuotaError) job.overflow = error.message;
      else {
        job.failure = error.message;
        if (/wrong|mismatch|stale/i.test(error.message)) job.correctnessError = error.message;
      }
    } finally {
      if (!job.terminal) {
        if (!job.instanceDisposed) instance?.dispose();
        job.pendingInstance = undefined;
        item?.template.dispose();
        preparedTemplates.delete(job.id);
        dropReady(job, job.abortReason ?? job.overflow ?? 'failure');
        terminal(job, job.abortReason ? 'cancelled' : job.overflow ? 'rejected' : 'failed',
          job.abortReason ?? job.overflow ?? job.failure ?? 'unknown');
      }
    }
  }

  function pump() {
    if (actual) return;
    for (let job; (job = queue.take(point(), queued => queued.generation === generation));) {
      emit('admitted', job, { reserved: job.estimate });
      void start(job);
    }
  }

  function offer(item) {
    const plan = calibration[item.source === 0 ? 0 : 1];
    const job = { ...item, controller: new AbortController(), sourceId: assetIds[item.source],
      offeredAt: point(),
      estimate: { source: bytes[item.source].byteLength, packet: plan.packet, gpu: plan.gpu, scratch: 0 } };
    jobs.set(job.id, job);
    unsettled++;
    emit('offered', job, { assetId: job.sourceId, desiredAt: job.at, sourceIndex: job.source });
    if (actual) {
      void start(job);
      sample();
    }
    else {
      const rejected = queue.add(job, point());
      if (rejected) terminal(job, 'rejected', rejected);
      else pump();
    }
  }

  function changeGeneration() {
    generation++;
    emit('scene_changed', null);
    for (const job of jobs.values()) {
      if (job.generation === generation) continue;
      if (job.terminal) { retire(job); continue; }
      if (job.pendingInstance) {
        job.pendingInstance.dispose();
        job.instanceDisposed = true;
      }
      emit('cancel_requested', job, { reason: 'stale' });
      job.controller.abort(new DOMException('stale', 'AbortError'));
      if (queue.cancelWaiting(job.id)) terminal(job, 'cancelled', 'stale');
    }
  }

  const plan = trace.map(job => ({ at: job.at, run: () => offer(job) }));
  if (spec.switchAt !== undefined) plan.unshift({ at: spec.switchAt, run: changeGeneration });
  plan.sort((a, b) => a.at - b.at);
  try {
    for (const item of plan) {
      const delay = item.at - point();
      if (delay > 0) await hold(delay);
      item.run();
    }
    offerDone = true;
    maybeDone();
    await drained;
    sample();
    const settledAt = performance.now();
    tracking.settledAt = settledAt;
    await inputDone;
    const remaining = started + inputWindowMs - performance.now();
    if (remaining > 0) await hold(Math.ceil(remaining));
    const lastObservedFrameAt = await nextFrame();
    const frames = frameBoundaries.filter(frame => frame.from !== null && frame.to >= started && frame.from < settledAt)
      .map(frame => frame.to - frame.from);
    return { events, frames, frameBoundaries, inputs, packets, peak, overcommitDurationMs, overcommitCount, recoveryMs,
      browserTimeOrigin: performance.timeOrigin, started, settledAt, lastObservedFrameAt,
      durationMs: settledAt - started, ready: ready.status(), quota: pipeline.status(),
      admission: queue.status(), owned: owners.size, templates: preparedTemplates.size,
      errors: [...jobs.values()].flatMap(job => job.correctnessError ? [job.correctnessError] : []) };
  } finally { tracking = undefined; }
}

window.__h31 = { prepare, replay, dispose: teardown, active: () => Boolean(tracking), inputDone: () => tracking?.markInputDone() };
window.addEventListener('pagehide', teardown, { once: true });

