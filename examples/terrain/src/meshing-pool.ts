import type { prepareChunk } from './mesh.js';
import { readMeshBuffers, type TerrainMesh } from './mesh-buffers.js';
import { unpackMesh } from './mesh-payload.js';
import { MAX_INPUT_BYTES, MAX_JOBS, maxQuads, reserveMeshBytes, type Reply, type Request, type TransferFormat } from './meshing-protocol.js';

export type Prepared = ReturnType<typeof prepareChunk>;
type Work = Extract<Reply, { type: 'mesh' }>['work'];
export type MeshResult = { geometry: TerrainMesh; work: Work; packMs: number; materializeMs: number;
  dispatchAt: number; receivedAt: number; outputTransferBytes: number;
  writer?: Extract<Reply, { type: 'mesh' }>['writer'] & { receiverCopiedBytes: number } };
export class TerrainWorkerFault extends Error {}

type WorkerPort = Pick<Worker, 'onmessage' | 'onerror' | 'onmessageerror' | 'postMessage' | 'terminate'>;
type Pending = { id: number; job: Prepared; crash: boolean; removeAbort?: () => void;
  resolve: (value: MeshResult) => void; reject: (error: unknown) => void; dispatchAt?: number; slot?: Slot };
type Slot = { worker: WorkerPort; ready: boolean; scratchBytes: number; work?: Pending; deadline?: ReturnType<typeof setTimeout> };

export function lifecycleStats() {
  return { workersStarted: 0, workersStopped: 0, workerHandlers: 0, abortListeners: 0,
    cancelledBefore: 0, cancelledQueued: 0, cancelledCompute: 0, faults: 0, replacements: 0, peakDecodeBytes: 0 };
}

function spawnMesher() {
  return new Worker(new URL('./meshing-worker.ts', import.meta.url), { type: 'module' });
}

export function createMeshingPool(count: 2 | 4, format: TransferFormat,
  stats = lifecycleStats(), createWorker: () => WorkerPort = spawnMesher) {
  const slots = new Set<Slot>(), waiting: Pending[] = [];
  let nextId = 0, admittedBytes = 0, admitted = 0, warmed = false, closed = false, fault: Error | undefined;
  const initiatedAt = performance.now();
  let resolveReady!: (ms: number) => void, rejectReady!: (error: Error) => void;
  const ready = new Promise<number>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });

  function release(request: Pending) {
    admitted--;
    admittedBytes -= request.job.inputBytes;
    request.removeAbort?.();
    request.removeAbort = undefined;
    request.slot = undefined;
  }

  function stop(slot: Slot) {
    if (!slots.delete(slot)) return;
    clearTimeout(slot.deadline);
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    slot.worker.onmessageerror = null;
    stats.workerHandlers -= 3;
    slot.worker.terminate();
    stats.workersStopped++;
  }

  function close(error: Error = new DOMException('Terrain worker pool closed', 'AbortError')) {
    if (closed) return;
    closed = true;
    fault = error;
    rejectReady(error);
    for (const slot of slots) {
      stop(slot);
      if (!slot.work) continue;
      const request = slot.work;
      slot.work = undefined;
      release(request);
      request.reject(error);
    }
    for (const request of waiting.splice(0)) {
      release(request);
      request.reject(error);
    }
  }

  function replace(slot: Slot, reason: unknown) {
    const request = slot.work;
    slot.work = undefined;
    stop(slot);
    if (request) {
      release(request);
      request.reject(reason);
    }
    if (closed) return;
    try {
      startWorker();
      stats.replacements++;
    } catch (cause) {
      close(new TerrainWorkerFault('Could not replace the terrain worker', { cause }));
    }
    dispatch();
  }

  function fail(slot: Slot, reason: TerrainWorkerFault) {
    if (!slots.has(slot)) return;
    stats.faults++;
    if (warmed && slot.ready) replace(slot, reason);
    else close(reason);
  }

  function abort(request: Pending, reason: unknown) {
    if (request.slot) {
      stats.cancelledCompute++;
      replace(request.slot, reason);
    } else {
      const index = waiting.indexOf(request);
      if (index < 0) return;
      stats.cancelledQueued++;
      waiting.splice(index, 1);
      release(request);
      request.reject(reason);
    }
  }

  function dispatch() {
    if (closed || !warmed) return;
    for (const slot of slots) {
      if (!slot.ready || slot.work || !waiting.length) continue;
      const request = waiting.shift()!;
      request.dispatchAt = performance.now();
      request.slot = slot;
      slot.work = request;
      slot.deadline = setTimeout(() => fail(slot, new TerrainWorkerFault(`Terrain worker task ${request.id} timed out`)), 30_000);
      const message: Request = { type: 'mesh', id: request.id, input: request.job.input, format, crash: request.crash };
      try {
        const buffer = message.input.halo.buffer;
        slot.worker.postMessage(message, [buffer]);
        if (buffer.byteLength !== 0) throw new Error('Terrain halo ownership was not transferred');
      } catch (cause) {
        fail(slot, new TerrainWorkerFault('Terrain worker dispatch failed', { cause }));
        return;
      }
    }
  }

  function receive(slot: Slot, reply: Reply) {
    if (closed || !slots.has(slot)) return;
    if (!slot.ready) {
      if (reply?.type !== 'ready' || reply.buffer.byteLength !== 1 || new Uint8Array(reply.buffer)[0] !== 41) {
        fail(slot, new TerrainWorkerFault('Terrain worker transfer handshake failed'));
        return;
      }
      clearTimeout(slot.deadline);
      slot.ready = true;
      if (!warmed && slots.size === count && [...slots].every(item => item.ready)) {
        warmed = true;
        resolveReady(performance.now() - initiatedAt);
      }
      dispatch();
      return;
    }
    const request = slot.work;
    if (!request || !reply || reply.type === 'ready' || reply.id !== request.id) {
      fail(slot, new TerrainWorkerFault('Unexpected terrain worker reply'));
      return;
    }
    if (reply.type === 'error') { fail(slot, new TerrainWorkerFault(reply.message)); return; }
    clearTimeout(slot.deadline);
    const receivedAt = performance.now();
    let result: MeshResult;
    try {
      if (reply.buffer.byteLength > reserveMeshBytes(request.job.input.side, format)) throw new Error('Terrain worker output byte limit exceeded');
      stats.peakDecodeBytes = Math.max(stats.peakDecodeBytes, reply.buffer.byteLength);
      const limit = maxQuads(request.job.input.side, format);
      const geometry = format === 'legacy' ? unpackMesh(reply.buffer, limit) : readMeshBuffers(reply.buffer, limit);
      result = { geometry, work: reply.work, packMs: reply.packMs, materializeMs: performance.now() - receivedAt,
        dispatchAt: request.dispatchAt!, receivedAt, outputTransferBytes: reply.buffer.byteLength,
        writer: { ...reply.writer, receiverCopiedBytes: format === 'legacy' ? reply.buffer.byteLength : 0 } };
    } catch (cause) {
      fail(slot, new TerrainWorkerFault('Terrain worker returned an invalid mesh', { cause }));
      return;
    }
    if (!request.job.input.planes) slot.scratchBytes = reply.writer.scratchBytes;
    slot.work = undefined;
    release(request);
    request.resolve(result);
    dispatch();
  }

  function startWorker() {
    const worker = createWorker();
    const slot: Slot = { worker, ready: false, scratchBytes: 0 };
    slots.add(slot);
    stats.workersStarted++;
    worker.onmessage = (event: MessageEvent<Reply>) => receive(slot, event.data);
    worker.onerror = event => {
      event.preventDefault();
      fail(slot, new TerrainWorkerFault(event.message || 'Terrain worker failed'));
    };
    worker.onmessageerror = () => fail(slot, new TerrainWorkerFault('Could not decode terrain worker reply'));
    stats.workerHandlers += 3;
    slot.deadline = setTimeout(() => fail(slot, new TerrainWorkerFault('Terrain worker handshake timed out')), 10_000);
    const buffer = new Uint8Array([41]).buffer;
    try {
      worker.postMessage({ type: 'ping', buffer } satisfies Request, [buffer]);
      if (buffer.byteLength !== 0) throw new Error('Transferable ArrayBuffer is unavailable');
    } catch (cause) {
      stop(slot);
      throw cause;
    }
  }

  try {
    for (let index = 0; index < count; index++) startWorker();
  } catch (cause) {
    stats.faults++;
    close(new TerrainWorkerFault('Could not initialize terrain workers', { cause }));
  }

  return {
    ready,
    get closed() { return closed; },
    get size() { return slots.size; },
    get scratchBytes() { return [...slots].reduce((bytes, slot) => bytes + slot.scratchBytes, 0); },
    status() { return { admitted, admittedBytes, waiting: waiting.length, running: [...slots].filter(slot => slot.work).length }; },
    submit(jobs: readonly Prepared[], signal?: AbortSignal, crash = false) {
      if (signal?.aborted) {
        stats.cancelledBefore += jobs.length;
        return Promise.reject(signal.reason);
      }
      if (closed) return Promise.reject(fault);
      const bytes = jobs.reduce((sum, job) => sum + job.inputBytes, 0);
      if (admitted + jobs.length > MAX_JOBS || admittedBytes + bytes > MAX_INPUT_BYTES) {
        return Promise.reject(new Error('Terrain worker queue budget exceeded'));
      }
      admitted += jobs.length;
      admittedBytes += bytes;
      const result = jobs.map(job => new Promise<MeshResult>((resolve, reject) => {
        const request: Pending = { id: ++nextId, job, crash, resolve, reject };
        waiting.push(request);
        if (!signal) return;
        const cancelled = () => abort(request, signal.reason);
        signal.addEventListener('abort', cancelled, { once: true });
        stats.abortListeners++;
        request.removeAbort = () => {
          signal.removeEventListener('abort', cancelled);
          stats.abortListeners--;
        };
      }));
      dispatch();
      return Promise.all(result);
    },
    close,
  };
}
