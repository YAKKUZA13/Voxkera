import type { Scene } from '@babylonjs/core/scene.js';
import { characterTemplateScene, publishPreparedCharacter } from './character-template.js';
import type { CharacterInstance, CharacterInstantiateOptions, CharacterTemplate, CharacterTemplateOptions,
  CharacterVector } from './character-types.js';
import { createRuntimePublication } from './runtime-model-publication.js';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';
import type { RuntimePreparation, RuntimeRoles, RuntimeWorkReply, RuntimeWorkRequest } from './runtime-model-work.js';

export { RuntimeModelQuotaError } from './runtime-model-quota.js';
export type { RuntimeRoles } from './runtime-model-work.js';

export interface RuntimeModelPipelineOptions {
  readonly workers?: 1 | 2 | 4;
  readonly frameBudgetMs?: number;
  readonly maxModelBytes?: number;
  readonly maxPreparedBytes?: number;
  readonly maxSourceBytes?: number;
  readonly maxQueuedJobs?: number;
  /** Optional same-origin URL for the packaged runtime-model-worker.js. */
  readonly workerUrl?: string | URL;
}

export interface RuntimeModelRequest {
  readonly template?: CharacterTemplateOptions;
  readonly roles?: RuntimeRoles;
  readonly signal?: AbortSignal;
}

export interface RuntimeModelSpawn {
  readonly options?: CharacterInstantiateOptions;
  readonly position?: CharacterVector;
}

type Lane = { busy: boolean; worker?: Worker };
const now = () => performance.timeOrigin + performance.now();
const cancelled = () => new DOMException('Runtime model pipeline was disposed', 'AbortError');
const MiB = 1024 * 1024;

function positiveInteger(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive safe integer`);
}

/** Scene-owned scheduling and temporary buffers. Returned templates and actors belong to the caller. */
export function createRuntimeModelPipeline(scene: Scene, options: RuntimeModelPipelineOptions = {}) {
  if (scene.isDisposed) throw cancelled();
  if (typeof Worker !== 'function' || typeof requestAnimationFrame !== 'function') {
    throw new Error('Runtime model pipeline requires browser Worker and requestAnimationFrame support');
  }
  const { workers = 2, frameBudgetMs = 4, maxModelBytes = 8 * MiB, maxPreparedBytes = 32 * MiB,
    maxSourceBytes = MiB, maxQueuedJobs = 32, workerUrl } = options;
  if (workers !== 1 && workers !== 2 && workers !== 4) throw new RangeError('workers must be 1, 2 or 4');
  if (!Number.isFinite(frameBudgetMs) || frameBudgetMs <= 0) throw new RangeError('frameBudgetMs must be positive and finite');
  positiveInteger(maxModelBytes, 'maxModelBytes');
  positiveInteger(maxPreparedBytes, 'maxPreparedBytes');
  positiveInteger(maxSourceBytes, 'maxSourceBytes');
  positiveInteger(maxQueuedJobs, 'maxQueuedJobs');
  if (maxModelBytes > maxPreparedBytes) throw new RangeError('maxModelBytes exceeds maxPreparedBytes');
  const workerLocation = workerUrl?.toString();
  const lifetime = new AbortController();
  const publication = createRuntimePublication(frameBudgetMs);
  const lanes: Lane[] = Array.from({ length: Math.min(workers, Math.floor(maxPreparedBytes / maxModelBytes)) }, () => ({ busy: false }));
  const waiting: ((lane: Lane) => void)[] = [];
  let nextId = 0, workersStarted = 0, workersStopped = 0, spawns = 0, preparing = 0, rejectedByQuota = 0;
  let sourceBytes = 0, preparedCount = 0, preparedBytes = 0;
  let peakSourceBytes = 0, peakPreparedBytes = 0, peakPreparedCount = 0, peakWaiting = 0, peakReservedBytes = 0;

  function stop(lane: Lane) {
    if (!lane.worker) return;
    lane.worker.terminate(); lane.worker = undefined; workersStopped++;
  }

  function dispose() {
    if (lifetime.signal.aborted) return;
    scene.onDisposeObservable.remove(observer);
    lifetime.abort(cancelled());
    lanes.forEach(stop);
  }
  const observer = scene.onDisposeObservable.addOnce(dispose);

  function quota(message: string) {
    rejectedByQuota++;
    return new RuntimeModelQuotaError(message);
  }

  function acquire(signal: AbortSignal): Lane | Promise<Lane> {
    const available = lanes.find(lane => !lane.busy);
    if (available) {
      available.busy = true;
      peakReservedBytes = Math.max(peakReservedBytes, lanes.filter(lane => lane.busy).length * maxModelBytes);
      return available;
    }
    return new Promise((resolve, reject) => {
      const receive = (lane: Lane) => { signal.removeEventListener('abort', abort); resolve(lane); };
      const abort = () => {
        waiting.splice(waiting.indexOf(receive), 1);
        reject(signal.reason);
      };
      waiting.push(receive);
      peakWaiting = Math.max(peakWaiting, waiting.length);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  function release(lane: Lane) {
    const next = waiting.shift();
    if (next) next(lane);
    else lane.busy = false;
  }

  function dispatch(lane: Lane, source: Uint8Array<ArrayBuffer>, roles: RuntimeRoles | undefined, signal: AbortSignal) {
    const dispatchedAt = now();
    if (!lane.worker) {
      lane.worker = workerLocation ? new Worker(workerLocation, { type: 'module' })
        : new Worker(new URL('./runtime-model-worker.js', import.meta.url), { type: 'module' });
      workersStarted++;
    }
    const worker = lane.worker;
    const id = ++nextId;
    return new Promise<{ prepared: RuntimePreparation; dispatchedAt: number; preparedAt: number; transportMs: number }>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
      };
      const fail = (reason: unknown) => { finish(); stop(lane); reject(reason); };
      const abort = () => fail(signal.reason);
      const timeout = setTimeout(() => fail(new Error('Runtime model Worker timed out')), 30_000);
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }: MessageEvent<RuntimeWorkReply>) => {
        if (data.id !== id) { fail(new Error('Runtime Worker job ID mismatch')); return; }
        finish();
        if ('error' in data) { reject(data.quota ? quota(data.error) : new Error(data.error)); return; }
        const preparedAt = now();
        resolve({ prepared: data.prepared, dispatchedAt, preparedAt,
          transportMs: data.beganAt - dispatchedAt + preparedAt - data.sentAt });
      };
      worker.onerror = event => { event.preventDefault(); fail(new Error(event.message)); };
      worker.onmessageerror = () => fail(new Error('Could not decode the runtime Worker reply'));
      try {
        worker.postMessage({ id, source, roles, maxPreparedBytes: maxModelBytes } satisfies RuntimeWorkRequest, [source.buffer]);
        if (source.byteLength !== 0) throw new Error('Recipe ownership did not transfer');
      } catch (error) { fail(error); }
    });
  }

  function status() {
    const active = lanes.filter(lane => lane.busy).length;
    return { workers: lanes.filter(lane => lane.worker).length, workersStarted, workersStopped,
      active, preparing, spawning: spawns, waiting: waiting.length, preparedCount, preparedBytes, sourceBytes,
      reservedBytes: active * maxModelBytes, peakReservedBytes, peakPreparedCount, peakPreparedBytes, peakSourceBytes, peakWaiting,
      rejectedByQuota, publication: publication.status() };
  }

  return {
    status, dispose,
    async create(source: Uint8Array, request: RuntimeModelRequest = {}) {
      const enqueuedAt = now();
      const signal = request.signal ? AbortSignal.any([request.signal, lifetime.signal]) : lifetime.signal;
      signal.throwIfAborted();
      if (source.byteLength > maxSourceBytes) throw quota(`Recipe exceeds ${maxSourceBytes} source bytes`);
      if (waiting.length >= maxQueuedJobs && lanes.every(lane => lane.busy)) throw quota('Runtime model queue is full');
      const snapshot = new Uint8Array(source);
      const inputBytes = snapshot.byteLength;
      const templateOptions = structuredClone(request.template ?? {}), roles = structuredClone(request.roles);
      sourceBytes += inputBytes;
      peakSourceBytes = Math.max(peakSourceBytes, sourceBytes);
      let lane: Lane | undefined, held = 0, queuedBytes = inputBytes;
      try {
        lane = await acquire(signal);
        signal.throwIfAborted();
        let result;
        preparing++;
        try {
          const preparingModel = dispatch(lane, snapshot, roles, signal);
          sourceBytes -= queuedBytes; queuedBytes = 0;
          result = await preparingModel;
        } finally { preparing--; }
        signal.throwIfAborted();
        const { prepared } = result;
        const bytes = prepared.geometryBytes + prepared.metadataBytes;
        if (bytes > maxModelBytes) throw quota(`Worker packet exceeds ${maxModelBytes} prepared bytes`);
        held = bytes;
        preparedCount++; preparedBytes += held;
        peakPreparedBytes = Math.max(peakPreparedBytes, preparedBytes);
        peakPreparedCount = Math.max(peakPreparedCount, preparedCount);
        let submitMs = 0, publishWaitMs = 0;
        const template = await publishPreparedCharacter(scene, prepared, templateOptions, signal, work => {
          const waitingAt = performance.now();
          return publication.submit(() => {
            const start = performance.now();
            publishWaitMs += start - waitingAt;
            work();
            submitMs += performance.now() - start;
          }, signal);
        });
        if (signal.aborted) { template.dispose(); signal.throwIfAborted(); }
        return { template, id: prepared.rig.id, partCount: prepared.rig.parts.length, timings: {
          ...prepared.metrics, compileMs: prepared.compileMs, meshMs: prepared.meshMs, packMs: prepared.packMs,
          inputBytes, outputBytes: held, geometryBytes: prepared.geometryBytes, metadataBytes: prepared.metadataBytes,
          transportMs: result.transportMs, queueMs: result.dispatchedAt - enqueuedAt,
          dispatchedAt: result.dispatchedAt, preparedAt: result.preparedAt,
          submitMs, publishWaitMs,
        } };
      } finally {
        sourceBytes -= queuedBytes;
        if (held) { preparedCount--; preparedBytes -= held; }
        if (lane) release(lane);
      }
    },
    async instantiateBatch(template: CharacterTemplate, requests: readonly RuntimeModelSpawn[], external?: AbortSignal) {
      const signal = external ? AbortSignal.any([external, lifetime.signal]) : lifetime.signal;
      signal.throwIfAborted();
      if (characterTemplateScene(template) !== scene) throw new TypeError('Template belongs to a different scene');
      if (requests.length > 256 || spawns >= maxQueuedJobs) throw quota('Runtime instance batch limit exceeded');
      const entries = structuredClone(requests);
      const instances: CharacterInstance[] = [], instanceTimes: number[] = [];
      let publishWaitMs = 0;
      spawns++;
      try {
        for (const { options: instanceOptions, position } of entries) {
          const waitingAt = performance.now();
          const pending = publication.submit(() => {
            const startedAt = performance.now();
            publishWaitMs += startedAt - waitingAt;
            const instance = template.instantiate(instanceOptions);
            instances.push(instance);
            if (position) instance.root.position.set(...position);
            instanceTimes.push(performance.now() - startedAt);
          }, signal);
          if (pending) await pending;
        }
        signal.throwIfAborted();
        return { instances, instanceTimes, publishWaitMs };
      } catch (error) {
        instances.forEach(instance => instance.dispose());
        throw error;
      } finally { spawns--; }
    },
  };
}

export type RuntimeModelPipeline = ReturnType<typeof createRuntimeModelPipeline>;
