import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Ray } from '@babylonjs/core/Culling/ray.js';
import { Scene } from '@babylonjs/core/scene.js';
import { compileCharacterAsset, createCharacterAssetTemplate, createRuntimeModelPipeline,
  getCharacterTemplateFootprint } from '@voxkera/voxel-babylon';
import { installRenderProbe } from '../../scripts/m0-r1-render-probe.mjs';
import { createReadyLedger, createSpawnPolicy, descriptorBytes, packetBytes } from './policy.mjs';

const canvas = document.querySelector('#scene');
const now = () => performance.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
const renderPosition = index => index < 64 ? [index % 8 * 1.4 - 4.9, 4.9 - Math.floor(index / 8) * 1.4, 0] :
  [30 + index % 20 * 1.2, Math.floor(index / 20) * 1.2, 0];
installRenderProbe();

function resources(scene) {
  return [scene.meshes.length, scene.transformNodes.length, scene.materials.length, scene.multiMaterials.length, scene.geometries.length];
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function getScene() {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: true });
  const scene = new Scene(engine);
  const camera = new FreeCamera('view', new Vector3(0, 0, -25), scene);
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.orthoLeft = -7;
  camera.orthoRight = 7;
  camera.orthoTop = 6;
  camera.orthoBottom = -6;
  const light = new HemisphericLight('key', new Vector3(0, 1, -1), scene);
  light.intensity = .9;
  scene.clearColor = new Color4(.06, .07, .08, 1);
  scene.activeCamera = camera;
  const instrumentation = new SceneInstrumentation(scene);
  const gl = canvas.getContext('webgl2');
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  const graphics = { webGLVersion: engine.webGLVersion,
    renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
    crossOriginIsolated, dpr: devicePixelRatio };
  return { engine, scene, camera, instrumentation, graphics,
    dispose() { instrumentation.dispose(); scene.dispose(); engine.dispose(); },
  };
}

function pickActor(scene, actor) {
  const mesh = actor.root.getChildMeshes().find(item => (item.getIndices()?.length ?? 0) >= 3);
  if (!mesh) return false;
  const indices = mesh.getIndices();
  const values = mesh.getVerticesData('position');
  const world = mesh.computeWorldMatrix(true);
  const point = channel => Vector3.TransformCoordinates(Vector3.FromArray(values, indices[channel] * 3), world);
  const a = point(0), b = point(1), c = point(2);
  const center = a.add(b).add(c).scale(1 / 3);
  const normal = Vector3.Cross(b.subtract(a), c.subtract(a)).normalize();
  const hit = scene.pickWithRay(new Ray(center.add(normal.scale(.03)), normal.scale(-1), .06), candidate => candidate === mesh);
  return hit?.hit === true && hit.pickedMesh === mesh;
}

function sourceKey(scenario, index) {
  if (scenario.source === 'worker-unique') return 'knight-' + index;
  if (scenario.source === 'worker-shared') return 'knight-0';
  if (scenario.source === 'mixed') return index === 1 ? 'heavy' : index % 6 === 0 ? 'owl' : 'small';
  return scenario.source;
}

function sampleActor(actor, job) {
  return {
    actor: actor.root.uniqueId,
    templateKey: job.templateKey,
    parts: [...actor.parts.keys()],
    position: actor.root.position.asArray(),
    parent: actor.root.parent?.metadata?.h30JobId ?? null,
    graph: [...actor.parts].map(([key, part]) => [key, actor.parts.has(part.parent?.name) ? part.parent.name : null]),
  };
}

window.runH30 = async function runH30({ scenario, variant, caps, sources, offerWindowMs }) {
  window.h30Phase = 'setup';
  window.h30GoAt = null;
  const context = getScene();
  const { scene, camera, instrumentation, graphics } = context;
  const runtime = createRuntimeModelPipeline(scene, { workers: caps.workers, frameBudgetMs: 4,
    maxModelBytes: caps.workerMaximumPacket, maxPreparedBytes: caps.workerPreparedBytes,
    workerUrl: new URL('runtime-model-worker.js', location.href),
  });
  const trace = [], errors = [], frames = [], input = [], ingress = [], resourceSamples = [], operations = [];
  const templates = new Map(), templateReadyAt = new Map(), actors = new Map();
  const jobs = Array.from({ length: scenario.count }, (_, id) => {
    const templateKey = sourceKey(scenario, id);
    const position = renderPosition(id);
    const priority = id < 16 ? 2 : id < 64 ? 1 : 0;
    const descriptor = { id, templateKey, position, priority };
    return { ...descriptor, generation: 1, leaseId: id, bytes: descriptorBytes(descriptor),
      offeredDue: scenario.arrival === 'steady' ? Math.floor(id / scenario.batch) * scenario.arrivalMs : 0 };
  });
  const ledger = createReadyLedger(caps, now, event => {
    trace.push(event);
    const job = jobs[event[1]];
    if (event[0] === 'ready_accepted') job.readyAt = event[5];
    if (event[0] === 'publish_started') job.startedAt = event[5];
    if (event[0] === 'published') job.publishedAt = event[5];
  });
  const policy = createSpawnPolicy(variant, now);
  const abort = new AbortController();
  const isWorker = scenario.source.startsWith('worker-');
  let phaseStarted, phaseEnded;
  let frameHandle, publicationTurn, running = true, previousFrame, markerX = 0, inputPending = [];
  let activeWindow = [], awaiting = new Set(), nextWindow = 0, windowIndex = 0;
  let fill, maybeFinish;
  let peakPending = 0, totalOffered = 0, totalAccepted = 0;

  function commitActor(job, actor) {
    if (actors.get(job.id) !== actor) throw new Error('Public API actor identity mismatch');
    ledger.finish(job, 'published');
  }

  function registerTemplate(key, template) {
    if (templates.has(key)) throw new Error('Duplicate template ' + key);
    const original = template.instantiate.bind(template);
    template.instantiate = options => {
      const job = jobs[options?.h30JobId];
      if (!job) return original(options);
      if (actors.has(job.id)) throw new Error('Instance called twice');
      ledger.start(job);
      const start = now();
      const actor = original(options);
      job.spawnCpuMs = now() - start;
      actors.set(job.id, actor);
      actor.root.metadata = { h30JobId: job.id, generation: job.generation };
      if (job.id < 64) {
        const sample = actor.root.getChildMeshes().find(mesh => mesh.isEnabled());
        sample?.onAfterRenderObservable.addOnce(() => { job.visibleAt = now(); });
      }
      return actor;
    };
    templates.set(key, template);
    templateReadyAt.set(key, now());
  }

  function executeCandidate(job) {
    try {
      const actor = templates.get(job.templateKey).instantiate({ h30JobId: job.id });
      actor.root.position.set(...job.position);
      commitActor(job, actor);
    } catch (error) {
      actors.get(job.id)?.dispose();
      ledger.finish(job, 'failed', String(error));
      errors.push(String(error));
    }
  }

  async function stockGroup(group) {
    try {
      const template = templates.get(group[0].templateKey);
      const result = await runtime.instantiateBatch(template, group.map(job =>
        ({ options: { h30JobId: job.id }, position: job.position })), abort.signal);
      result.instances.forEach((actor, index) => {
        group[index].stockCpuMs = result.instanceTimes[index];
        commitActor(group[index], actor);
      });
    } catch (error) {
      for (const job of group) {
        if (!ledger.hasTerminal(job)) ledger.finish(job, abort.signal.aborted ? 'cancelled' : 'failed', String(error));
      }
      errors.push(String(error));
    }
  }

  function drainStock() {
    const selected = new Map();
    for (const job of activeWindow) {
      if (job.readyAt === undefined || job.dispatched) continue;
      job.dispatched = true;
      if (!selected.has(job.templateKey)) selected.set(job.templateKey, []);
      selected.get(job.templateKey).push(job);
    }
    if (!selected.size) return;
    void Promise.all([...selected.values()].map(stockGroup)).then(() => {
      fill();
      maybeFinish();
    });
  }

  let fillCursor = 0;
  fill = () => {
    if (abort.signal.aborted) return;
    if (activeWindow.length && activeWindow.every(job => ledger.hasTerminal(job))) activeWindow = [];
    if (!activeWindow.length && nextWindow < jobs.length) {
      activeWindow = jobs.slice(nextWindow, nextWindow + caps.readyCount);
      awaiting = new Set(activeWindow);
      nextWindow += activeWindow.length;
      windowIndex++;
      fillCursor = 0;
    }
    peakPending = Math.max(peakPending, totalOffered - totalAccepted);
    // Steady waves and worker completions may become eligible out of order.
    // The logical window is kept until its last entry settles in all policies.
    for (const job of awaiting) {
      if (job.offeredAt === undefined || !templates.has(job.templateKey) ||
          ledger.hasTerminal(job)) continue;
      job.templateAt = templateReadyAt.get(job.templateKey);
      const outcome = ledger.accept(job);
      if (outcome === 'backpressure') break;
      awaiting.delete(job);
      if (outcome === 'accepted') {
        job.window = windowIndex;
        fillCursor++;
        totalAccepted++;
        if (variant !== 'stock') policy.push(job);
      }
    }
    if (variant === 'stock') drainStock();
    else if (policy.immediate && policy.length && publicationTurn === undefined) {
      publicationTurn = setTimeout(() => {
        publicationTurn = undefined;
        const batch = policy.consume(0, executeCandidate);
        operations.push({ at: now(), ...batch, renderMs: null });
        fill();
        maybeFinish();
      }, 0);
    }
  };

  function onInput(event) {
    if (!event.isTrusted || event.repeat || !['KeyA', 'KeyD'].includes(event.code)) return;
    markerX = event.code === 'KeyA' ? -.1 : .1;
    camera.position.x = markerX;
    inputPending.push({ eventAt: event.timeStamp, handlerAt: now(), x: markerX, code: event.code });
  }
  window.addEventListener('keydown', onInput);

  function render(stamp) {
    if (!running) return;
    try {
      const start = now();
      scene.render();
      const end = now(), renderMs = end - start;
      for (const event of inputPending) input.push({ ...event,
        frameAt: event === inputPending.at(-1) && event.x === camera.position.x ? end : null, active: phaseStarted !== undefined &&
          event.eventAt >= phaseStarted && (phaseEnded === undefined || event.eventAt <= phaseEnded) });
      inputPending = [];
      if (phaseStarted !== undefined) {
        frames.push({
          at: end,
          previousVisibleAt: previousFrame?.drawAt ?? null,
          visibleIntervalMs: previousFrame === undefined ? null : end - previousFrame.drawAt,
          rafAt: stamp,
          previousRafAt: previousFrame?.rafAt ?? null,
          intervalMs: previousFrame === undefined ? null : stamp - previousFrame.rafAt,
          renderMs, drawCalls: instrumentation.drawCallsCounter.current });
        const status = runtime.status();
        resourceSamples.push([end, status.preparedBytes, status.preparedCount, status.publication.queuedSteps,
          status.preparing, fillCursor, ledger.stats().count, ledger.stats().bytes]);
      }
      previousFrame = { rafAt: stamp, drawAt: end };
      if (variant !== 'stock' && !policy.immediate && policy.length && publicationTurn === undefined) {
        publicationTurn = setTimeout(() => {
          publicationTurn = undefined;
          try {
            const batch = policy.consume(renderMs, executeCandidate);
            operations.push({ at: now(), ...batch, renderMs });
            fill();
            maybeFinish();
          } catch (error) { errors.push(String(error)); }
        }, 0);
      }
    } catch (error) { errors.push(String(error)); }
    frameHandle = requestAnimationFrame(render);
  }
  frameHandle = requestAnimationFrame(render);

  const baseline = resources(scene);
  const workerTimings = [];
  let proof, upload;
  const tasks = [];
  try {
    let sourceTemplates;
    const setupAt = now();
    if (!isWorker) {
      const keys = new Set(jobs.map(job => job.templateKey));
      for (const key of keys) {
        const source = sources[key].source;
        const result = compileCharacterAsset(JSON.parse(source));
        if (!result.ok) throw new Error(JSON.stringify(result.errors));
        registerTemplate(key, createCharacterAssetTemplate(scene, result.asset));
      }
      if (scenario.phase !== 'cold') {
        const warm = [...templates.values()].map(template => template.instantiate());
        await nextFrame();
        await nextFrame();
        warm.forEach(actor => actor.dispose());
      }
    }
    sourceTemplates = [...templates].map(([key, value]) => [key, getCharacterTemplateFootprint(value).geometryBytes]);

    window.h30Phase = 'armed';
    while (!Number.isFinite(window.h30GoAt)) await sleep(5);
    await sleep(Math.max(0, window.h30GoAt - Date.now()));
    const done = new Promise((resolve, reject) => {
      maybeFinish = () => {
        if (errors.length) reject(new Error(errors.join('\n')));
        if (ledger.terminalCount === jobs.length) { phaseEnded ??= now(); resolve(); }
      };
    });
    phaseStarted = now();
    window.h30Phase = 'running';
    window.__m0Render.arm();
    if (isWorker) {
      for (const key of new Set(jobs.map(job => job.templateKey))) {
        const source = sources[key];
        const task = runtime.create(new TextEncoder().encode(source.source), { signal: abort.signal }).then(result => {
          workerTimings.push({ key, sourceHash: source.hash, ...result.timings });
          registerTemplate(key, result.template);
          fill();
        }, error => { errors.push(String(error)); maybeFinish(); });
        tasks.push(task);
      }
    }
    for (let from = 0; from < jobs.length;) {
      const due = jobs[from].offeredDue;
      const wait = phaseStarted + due - now();
      if (wait > 0) await sleep(wait);
      while (from < jobs.length && jobs[from].offeredDue === due) {
        jobs[from].offeredAt = now();
        totalOffered++;
        from++;
      }
      ingress.push([due, from, now()]);
      fill();
    }
    await done;
    await Promise.all(tasks);
    const finish = phaseEnded;
    // Keep the frame sampler alive over a fixed input offer period and allow
    // pending visible meshes to enter the normal render loop.
    await sleep(Math.max(90, phaseStarted + offerWindowMs + 65 - now()));
    const measuredUntil = now();
    upload = await window.__m0Render.finish(phaseStarted, measuredUntil);
    const runtimeAtFinish = runtime.status();
    const reference = jobs.map(job => sampleActor(actors.get(job.id), job));
    const uniqueActors = new Set(reference.map(value => value.actor)).size;
    const visible = jobs.filter(job => job.id < 64 && job.visibleAt !== undefined);
    const picked = pickActor(scene, actors.get(0));
    const expectedPositions = reference.every((value, id) => equal(value.position, jobs[id].position));
    const visibleExpected = Math.min(jobs.length, 64);
    proof = { count: actors.size, uniqueActors, expectedPositions, picked,
      visibleExpected, visibleObserved: visible.length, ofCurrentGeneration: [...actors.values()]
        .every(actor => actor.root.metadata.generation === ledger.generation),
      allTemplateHashes: Object.fromEntries([...templates.keys()].map(key => [key, sources[key].hash])),
      actorProofs: reference.map(({ actor, ...semantic }) => semantic),
    };
    for (const actor of actors.values()) actor.dispose();
    for (const template of templates.values()) template.dispose();
    const after = resources(scene);
    const settled = ledger.stats();
    const cleaned = equal(baseline, after);
    const runtimeAtEnd = runtime.status();
    const correctness = { passed: actors.size === jobs.length && uniqueActors === jobs.length &&
      visible.length === visibleExpected && expectedPositions && picked && proof.ofCurrentGeneration && cleaned &&
      settled.count === 0 && settled.bytes === 0 &&
      runtimeAtEnd.preparedBytes + runtimeAtEnd.preparedCount + runtimeAtEnd.spawning + runtimeAtEnd.waiting === 0,
    baseline, after, cleaned, ...proof };
    return { timeOrigin: performance.timeOrigin, outcome: correctness.passed ? 'completed' : 'failed', graphics, correctness, phaseStarted, phaseEnded: finish,
      setupMs: phaseStarted - setupAt, input, frames, trace, jobs, ingress, operations, peakPending, workerTimings, settled,
      resourceSamples, runtimeAtFinish, upload, sourceTemplates, measuredUntil, finish };
  } finally {
    window.h30Phase = 'done';
    abort.abort();
    running = false;
    cancelAnimationFrame(frameHandle);
    clearTimeout(publicationTurn);
    window.removeEventListener('keydown', onInput);
    await Promise.allSettled(tasks);
    for (const actor of actors.values()) if (!actor.root.isDisposed()) actor.dispose();
    for (const template of templates.values()) template.dispose();
    runtime.dispose();
    context.dispose();
  }
};

window.verifyH30Lifecycle = async function verifyH30Lifecycle(source, candidate) {
  const shape = compileCharacterAsset(JSON.parse(source));
  if (!shape.ok) throw new Error(JSON.stringify(shape.errors));
  const context = getScene();
  let extra;
  const { scene } = context;
  const workerURL = new URL('runtime-model-worker.js', location.href);
  const runtime = createRuntimeModelPipeline(scene, { workerUrl: workerURL, frameBudgetMs: .2 });
  const control = createCharacterAssetTemplate(scene, shape.asset);
  const entries = [], log = [];
  const ledger = createReadyLedger({ readyCount: 4, readyBytes: 120 }, now, event => log.push(event));
  const scheduler = createSpawnPolicy(candidate, now);
  const make = (id, bytes = 48, priority = 1, generation = ledger.generation) =>
    ({ id, leaseId: id, bytes, generation, priority, templateKey: 'control', readyAt: now() });
  const assertions = {};
  const rootCounts = resources(scene);
  let parent, child;

  function publish(job, owner = control) {
    ledger.start(job);
    try {
      const actor = owner.instantiate();
      entries.push(actor);
      if (job.id === 'parent') parent = actor;
      if (job.id === 'child') { child = actor; actor.root.parent = parent.root; }
      ledger.finish(job, 'published');
    } catch (error) { ledger.finish(job, 'failed', String(error)); }
  }

  try {
    const p = make('parent', 48, 0), c = make('child', 48, 3);
    const cancel = make('cancel');
    assertions.parentAdmitted = ledger.accept(p) === 'accepted';
    assertions.sameIdCoalesced = ledger.accept(p) === 'duplicate';
    assertions.pendingRelease = ledger.accept(cancel) === 'accepted';
    ledger.finish(cancel, 'cancelled', 'release-while-ready');
    scheduler.push(p);
    scheduler.consume(0, publish);
    assertions.childAdmittedAfterParent = Boolean(parent) && ledger.accept(c) === 'accepted';
    scheduler.push(c);
    scheduler.consume(0, publish);
    assertions.parentAttachment = child.root.parent === parent.root;
    assertions.pick = pickActor(scene, parent);
    const closed = createCharacterAssetTemplate(scene, shape.asset);
    const failure = make('failure');
    assertions.actualFailedItem = ledger.accept(failure) === 'accepted';
    closed.dispose();
    publish(failure, closed);
    assertions.oversized = ledger.accept(make('oversized', 121)) === 'oversized';

    const activeAbort = new AbortController();
    const ab = runtime.create(new TextEncoder().encode(source), { signal: activeAbort.signal });
    await Promise.resolve();
    const before = runtime.status();
    activeAbort.abort();
    const [abResult] = await Promise.allSettled([ab]);
    assertions.actualWorkerCancellation = before.active > 0 && abResult.status === 'rejected' &&
      abResult.reason.name === 'AbortError' && runtime.status().active === 0;
    const returned = await runtime.create(new TextEncoder().encode(source));
    const late = make('late');
    ledger.newGeneration();
    assertions.lateOldGeneration = ledger.accept(late) === 'stale';
    returned.template.dispose();
    const fresh = make('parent');
    assertions.idReuseAfterSceneChange = ledger.accept(fresh) === 'accepted';
    ledger.finish(fresh, 'cancelled', 'scene-transition');
    const started = make('started-before-switch');
    assertions.oldStartedAdmitted = ledger.accept(started) === 'accepted';
    ledger.start(started);
    const staleActor = control.instantiate();
    ledger.newGeneration();
    try { ledger.finish(started, 'published'); }
    catch (error) { assertions.lateCommitRejected = error.message === 'Stale generation cannot publish'; }
    staleActor.dispose();
    if (ledger.hasTerminal(started)) assertions.lateCommitRejected = false;
    else ledger.finish(started, 'cancelled', 'stale');

    const batchAbort = new AbortController();
    const batch = runtime.instantiateBatch(control, Array.from({ length: 64 }, () => ({})), batchAbort.signal);
    const abortDeadline = now() + 2000;
    while (control.liveInstances <= entries.length && now() < abortDeadline) await sleep(1);
    assertions.batchHadPartialActors = control.liveInstances > entries.length && control.liveInstances < entries.length + 64;
    batchAbort.abort();
    const [batchResult] = await Promise.allSettled([batch]);
    assertions.stockAbortedBatchReleasesPartialActors = batchResult.status === 'rejected' &&
      batchResult.reason.name === 'AbortError' && control.liveInstances === entries.length;
    entries.forEach(actor => actor.dispose());
    assertions.referenceCounts = control.liveInstances === 0;
    assertions.resourceCounts = equal(resources(scene), rootCounts);
    const switching = runtime.instantiateBatch(control, Array.from({ length: 64 }, () => ({})));
    const switchDeadline = now() + 2000;
    while (control.liveInstances === 0 && now() < switchDeadline) await sleep(1);
    assertions.sceneSwitchedWithReadyWork = control.liveInstances > 0 && control.liveInstances < 64 &&
      runtime.status().spawning > 0;
    context.scene.dispose();
    const [switched] = await Promise.allSettled([switching]);
    assertions.switchCancelledPartialActors = switched.status === 'rejected' &&
      switched.reason.name === 'AbortError' && control.liveInstances === 0;
    extra = getScene();
    const old = await Promise.allSettled([runtime.create(new TextEncoder().encode(source))]);
    assertions.sceneDisposal = old[0].status === 'rejected' && runtime.status().active === 0 &&
      runtime.status().workersStarted === runtime.status().workersStopped;
    assertions.newSceneEmpty = extra.scene.meshes.length === 0;

    const shared = [];
    const packet = { geometryBytes: new Float32Array(24).byteLength, metadataBytes: new TextEncoder().encode('{"rig":1}').byteLength };
    const physical = packetBytes(packet);
    const uploadQueue = createReadyLedger({ readyCount: 2, readyBytes: physical }, now, event => shared.push(event));
    const first = { id: 'template-user-a', leaseId: 'packet-1', generation: 1, bytes: physical };
    const second = { ...first, id: 'template-user-b' };
    const capProbe = { ...first, id: 'template-user-c' };
    const a = uploadQueue.accept(first);
    const b = uploadQueue.accept(second);
    const cState = uploadQueue.accept(capProbe);
    const peak = uploadQueue.stats();
    uploadQueue.finish(first, 'cancelled', 'cancel-while-shared');
    const one = uploadQueue.stats();
    uploadQueue.start(second);
    uploadQueue.finish(second, 'published');
    assertions.h31SharedPacket = a === 'accepted' && b === 'accepted' && cState === 'backpressure' &&
      peak.count === 2 && peak.bytes === physical && one.bytes === physical && uploadQueue.stats().bytes === 0;
    const settled = ledger.stats();
    assertions.noLeftoverReady = settled.count === 0 && settled.bytes === 0;
    return { outcome: Object.values(assertions).every(Boolean) ? 'completed' : 'failed', candidate, assertions,
      spawn: log, templateUpload: { physical, records: shared }, before, after: runtime.status(), settled };
  } finally {
    entries.forEach(actor => { if (!actor.root.isDisposed()) actor.dispose(); });
    control.dispose();
    runtime.dispose();
    context.dispose();
    extra?.dispose();
  }
};

window.startH30Hidden = source => {
  const shape = compileCharacterAsset(JSON.parse(source));
  if (!shape.ok) throw new Error(JSON.stringify(shape.errors));
  const context = getScene();
  const events = [{ visibility: document.visibilityState, at: now() }];
  const made = [];
  const enginePipeline = createRuntimeModelPipeline(context.scene, {
    workerUrl: new URL('runtime-model-worker.js', location.href), frameBudgetMs: 1,
  });
  const template = createCharacterAssetTemplate(context.scene, shape.asset);
  let submittedAt, settleAt, status;
  function listener() {
    events.push({ visibility: document.visibilityState, at: now() });
    if (document.hidden && submittedAt === undefined) {
      submittedAt = now();
      void enginePipeline.instantiateBatch(template, Array.from({ length: 24 }, () => ({}))).then(result => {
        made.push(...result.instances);
        settleAt = now();
        status = 'completed';
      }, error => { settleAt = now(); status = String(error); });
    }
  }
  document.addEventListener('visibilitychange', listener);
  window.h30HiddenStatus = () => ({ events, submittedAt, settleAt, status, count: made.length, queue: enginePipeline.status() });
  window.h30HiddenClose = () => {
    document.removeEventListener('visibilitychange', listener);
    made.forEach(actor => actor.dispose());
    template.dispose();
    enginePipeline.dispose();
    context.dispose();
  };
};

window.verifyH30FramePause = async (source, holdMs) => {
  const shape = compileCharacterAsset(JSON.parse(source));
  if (!shape.ok) throw new Error(JSON.stringify(shape.errors));
  const context = getScene();
  const nativeRequest = window.requestAnimationFrame;
  const nativeCancel = window.cancelAnimationFrame;
  const frames = new Map(), actors = [];
  let serial = 0;
  window.requestAnimationFrame = callback => { frames.set(++serial, callback); return serial; };
  window.cancelAnimationFrame = id => { frames.delete(id); };
  const runtime = createRuntimeModelPipeline(context.scene, {
    workerUrl: new URL('runtime-model-worker.js', location.href), frameBudgetMs: 1,
  });
  const template = createCharacterAssetTemplate(context.scene, shape.asset);
  const control = new AbortController();
  const raw = [], samples = [];
  const ledger = createReadyLedger({ readyCount: 2, readyBytes: 120 }, now, event => raw.push(event));
  const policy = createSpawnPolicy('priority-4', now);
  const make = id => ({ id, generation: 1, bytes: 48, leaseId: id, priority: 1, templateKey: 'control', readyAt: now() });
  const candidateKeep = make('candidate-kept');
  const candidateDrop = make('candidate-dropped');
  for (const job of [candidateKeep, candidateDrop]) {
    if (ledger.accept(job) !== 'accepted') throw new Error('Candidate ready queue did not admit its test item');
    policy.push(job);
  }
  window.requestAnimationFrame(() => policy.consume(0, job => {
    ledger.start(job);
    const actor = template.instantiate();
    actor.root.position.x = -3;
    actors.push(actor);
    ledger.finish(job, 'published');
  }));
  function capture(stage) {
    samples.push({ stage, at: now(), callbacks: frames.size, actorCount: template.liveInstances,
      stock: runtime.status(), candidate: ledger.stats() });
  }

  try {
    const kept = runtime.instantiateBatch(template, [{ position: [1, 0, 0] }, { position: [2, 0, 0] }]);
    const dropped = runtime.instantiateBatch(template, [{ position: [5, 0, 0] }], control.signal);
    const outcomes = Promise.allSettled([kept, dropped]);
    const pausedAt = now();
    capture('paused');
    await sleep(holdMs / 2);
    control.abort();
    const waiting = policy.takePending();
    for (const job of waiting) {
      if (job === candidateDrop) ledger.finish(job, 'cancelled', 'paused-app-cancel');
      else policy.push(job);
    }
    await Promise.resolve();
    capture('cancelled-during-pause');
    await sleep(holdMs / 2);
    capture('before-resume');
    const resumedAt = now();
    for (let frame = 0; frame < 32 && (frames.size || runtime.status().spawning > 0); frame++) {
      const queued = [...frames.values()];
      frames.clear();
      queued.forEach(callback => callback(now()));
      await sleep(8);
    }
    const [survived, removed] = await outcomes;
    if (survived.status === 'fulfilled') actors.push(...survived.value.instances);
    capture('settled-after-resume');
    const passed = resumedAt - pausedAt >= holdMs - 20 && samples[0].stock.publication.queuedSteps === 2 &&
      samples[0].candidate.count === 2 && samples[1].stock.publication.queuedSteps === 1 &&
      samples[1].candidate.count === 1 && samples.slice(0, 3).every(sample => sample.actorCount === 0) &&
      survived.status === 'fulfilled' && survived.value.instances.length === 2 &&
      removed.status === 'rejected' && removed.reason.name === 'AbortError' && actors.length === 3 &&
      pickActor(context.scene, actors[0]) && runtime.status().spawning === 0 &&
      ledger.stats().count === 0 && ledger.stats().bytes === 0;
    return { outcome: passed ? 'completed' : 'failed', mode: 'controlled-rAF-pause',
      holdMs, heldWallMs: resumedAt - pausedAt, trustedVisibilityTransition: false, samples, raw,
      picked: actors[0] ? pickActor(context.scene, actors[0]) : false,
      stockOutcomes: [survived.status, removed.status], actualActors: actors.length };
  } finally {
    for (const actor of actors) actor.dispose();
    runtime.dispose();
    template.dispose();
    context.dispose();
    window.requestAnimationFrame = nativeRequest;
    window.cancelAnimationFrame = nativeCancel;
  }
};
