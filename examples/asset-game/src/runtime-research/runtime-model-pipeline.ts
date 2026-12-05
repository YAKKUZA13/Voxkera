import type { Scene } from '@babylonjs/core/scene.js';
import { createCharacterAssetTemplate, type CharacterTemplate, type CharacterTemplateOptions } from '@voxkera/voxel-babylon';
import { prepareRuntimeModel, type RuntimePreparation, type RuntimeRoles, type RuntimeWorkReply,
  type RuntimeWorkRequest } from './runtime-model-work.js';

export type RuntimePipelineMode = 'cooperative' | 'worker' | 'worker-budgeted';
export const runtimePipelineMode = (mode: string | null): RuntimePipelineMode | undefined =>
  mode === 'cooperative' || mode === 'worker' || mode === 'worker-budgeted' ? mode : undefined;

type Submit = (work: () => void) => void | Promise<void>;
const key = Symbol.for('@voxkera/experiment/runtime-model-template');
const publishPrepared = (createCharacterAssetTemplate as unknown as { [key]: (scene: Scene, prepared: RuntimePreparation,
  options: CharacterTemplateOptions, signal: AbortSignal, submit: Submit) => Promise<CharacterTemplate> })[key];
const now = () => performance.timeOrigin + performance.now();
const cancelled = () => new DOMException('Runtime model preparation was cancelled', 'AbortError');
const SLICE_MS = 4;
type Lane = { busy: boolean; worker?: Worker };

function yieldAfterRender(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    let task: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => { task = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 0); });
    function abort() {
      cancelAnimationFrame(frame);
      clearTimeout(task);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function createRuntimeModelPipeline(scene: Scene, mode: RuntimePipelineMode) {
  const lifetime = new AbortController();
  const lanes: Lane[] = Array.from({ length: mode === 'cooperative' ? 1 : 4 }, () => ({ busy: false }));
  const waiting: ((lane: Lane) => void)[] = [];
  let nextId = 0, workersStarted = 0, workersStopped = 0;
  let preparedCount = 0, preparedBytes = 0, peakPreparedBytes = 0, peakPreparedCount = 0, peakWaiting = 0;
  let deadline = 0, frame: Promise<void> | undefined;

  function stop(lane: Lane) {
    if (!lane.worker) return;
    lane.worker.terminate(); lane.worker = undefined; workersStopped++;
  }

  function close() {
    lifetime.abort(cancelled());
    lanes.forEach(stop);
  }
  scene.onDisposeObservable.addOnce(close);

  function acquire(signal: AbortSignal): Lane | Promise<Lane> {
    signal.throwIfAborted();
    const available = lanes.find(lane => !lane.busy);
    if (available) { available.busy = true; return available; }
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
      lane.worker = new Worker(new URL('./runtime-model-worker.ts', import.meta.url), { type: 'module' });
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
        if ('error' in data) { fail(new Error(data.error)); return; }
        const preparedAt = now();
        finish();
        resolve({ prepared: data.prepared, dispatchedAt, preparedAt,
          transportMs: data.beganAt - dispatchedAt + preparedAt - data.sentAt });
      };
      worker.onerror = event => { event.preventDefault(); fail(new Error(event.message)); };
      worker.onmessageerror = () => fail(new Error('Could not decode the runtime Worker reply'));
      try {
        const snapshot = source.slice();
        worker.postMessage({ id, source: snapshot, roles } satisfies RuntimeWorkRequest, [snapshot.buffer]);
        if (snapshot.byteLength !== 0) throw new Error('Recipe ownership did not transfer');
      } catch (error) { fail(error); }
    });
  }

  async function cooperate(source: Uint8Array<ArrayBuffer>, roles: RuntimeRoles | undefined, signal: AbortSignal) {
    const dispatchedAt = now(), iterator = prepareRuntimeModel(source, roles);
    let startedAt = performance.now(), result = iterator.next();
    while (!result.done) {
      if (performance.now() - startedAt >= SLICE_MS) {
        await yieldAfterRender(signal);
        startedAt = performance.now();
      }
      result = iterator.next();
    }
    return { prepared: result.value, dispatchedAt, preparedAt: now(), transportMs: 0 };
  }

  function submit(work: () => void, signal: AbortSignal) {
    signal.throwIfAborted();
    if (mode === 'worker' || (!frame && performance.now() < deadline)) { work(); return; }
    async function waitForBudget() {
      while (frame || performance.now() >= deadline) {
        frame ??= yieldAfterRender(lifetime.signal).finally(() => { deadline = performance.now() + SLICE_MS; frame = undefined; });
        await frame;
        signal.throwIfAborted();
      }
      work();
    }
    return waitForBudget();
  }

  function status() {
    return { workers: lanes.filter(lane => lane.worker).length, workersStarted, workersStopped,
      active: lanes.filter(lane => lane.busy).length, waiting: waiting.length, preparedCount, preparedBytes,
      peakPreparedCount, peakPreparedBytes, peakWaiting };
  }

  return {
    status, close, submit,
    resetPeaks() {
      if (lanes.some(lane => lane.busy)) throw new Error('Runtime pipeline is active');
      peakPreparedBytes = peakPreparedCount = peakWaiting = 0;
    },
    async create(source: Uint8Array<ArrayBuffer>, options: CharacterTemplateOptions, external: AbortSignal, roles?: RuntimeRoles) {
      const enqueuedAt = now();
      const signal = AbortSignal.any([external, lifetime.signal]);
      const lane = await acquire(signal);
      let held = 0;
      try {
        signal.throwIfAborted();
        const result = await (mode === 'cooperative' ? cooperate(source, roles, signal) : dispatch(lane, source, roles, signal));
        signal.throwIfAborted();
        const { prepared } = result;
        held = prepared.geometryBytes + prepared.metadataBytes;
        preparedCount++; preparedBytes += held;
        peakPreparedCount = Math.max(peakPreparedCount, preparedCount);
        peakPreparedBytes = Math.max(peakPreparedBytes, preparedBytes);
        let submitMs = 0, publishWaitMs = 0;
        const template = await publishPrepared(scene, prepared, options, signal, work => {
          const waitingAt = performance.now();
          return submit(() => {
            const start = performance.now();
            publishWaitMs += start - waitingAt;
            work();
            submitMs += performance.now() - start;
          }, signal);
        });
        return { template, id: prepared.rig.id, partCount: prepared.rig.parts.length, timings: {
          ...prepared.metrics, compileMs: prepared.compileMs, meshMs: prepared.meshMs, packMs: prepared.packMs,
          inputBytes: mode === 'cooperative' ? 0 : source.byteLength, outputBytes: mode === 'cooperative' ? 0 : held,
          geometryBytes: prepared.geometryBytes, metadataBytes: prepared.metadataBytes, transportMs: result.transportMs,
          queueMs: result.dispatchedAt - enqueuedAt, preparedAt: result.preparedAt, submitMs, publishWaitMs,
        } };
      } finally {
        if (held) { preparedCount--; preparedBytes -= held; }
        release(lane);
      }
    },
  };
}
