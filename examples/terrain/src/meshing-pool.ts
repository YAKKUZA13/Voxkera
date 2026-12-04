import type { prepareChunk } from './mesh.js';
import { readMeshBuffers, type TerrainMesh } from './mesh-buffers.js';
import { unpackMesh } from './mesh-payload.js';
import { MAX_INPUT_BYTES, MAX_JOBS, maxQuads, reserveMeshBytes, type Reply, type Request, type TransferFormat } from './meshing-protocol.js';

export type Prepared = ReturnType<typeof prepareChunk>;
type Work = Extract<Reply, { type: 'mesh' }>['work'];
export type MeshResult = { geometry: TerrainMesh; work: Work; packMs: number; materializeMs: number;
  dispatchAt: number; receivedAt: number; outputTransferBytes: number; pendingChunks: number; pendingBytes: number;
  writer?: Extract<Reply, { type: 'mesh' }>['writer'] & { receiverCopiedBytes: number } };
type Pending = { id: number; job: Prepared; resolve: (value: MeshResult) => void; reject: (error: Error) => void;
  dispatchAt?: number; pendingChunks?: number; pendingBytes?: number };
type Slot = { worker: Worker; ready: boolean; work?: Pending; deadline?: ReturnType<typeof setTimeout> };

export function createMeshingPool(count: 2 | 4, format: TransferFormat) {
  const slots: Slot[] = [], waiting: Pending[] = [];
  let nextId = 0, admittedBytes = 0, queuedBytes = 0, admitted = 0;
  let closed = false, fault: Error | undefined;
  let peakDecodeBytes = 0;
  const initiatedAt = performance.now();
  let resolveReady!: (ms: number) => void, rejectReady!: (error: Error) => void;
  const ready = new Promise<number>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const handshake = setTimeout(() => close(new Error('Terrain worker handshake timed out')), 10_000);

  function close(error = new Error('Terrain worker pool closed')) {
    if (closed) return;
    closed = true;
    fault = error;
    clearTimeout(handshake);
    rejectReady(error);
    for (const slot of slots) {
      clearTimeout(slot.deadline);
      slot.worker.terminate();
      slot.work?.reject(error);
      slot.work = undefined;
    }
    for (const request of waiting.splice(0)) request.reject(error);
    admitted = admittedBytes = queuedBytes = 0;
  }

  function dispatch() {
    if (closed || !slots.every(slot => slot.ready)) return;
    for (const slot of slots) {
      if (slot.work || waiting.length === 0) continue;
      const { length } = waiting;
      const request = waiting.shift()!;
      request.pendingChunks = length;
      request.pendingBytes = queuedBytes;
      queuedBytes -= request.job.inputBytes;
      request.dispatchAt = performance.now();
      slot.work = request;
      slot.deadline = setTimeout(() => close(new Error(`Terrain worker task ${request.id} timed out`)), 30_000);
      const message: Request = { type: 'mesh', id: request.id, input: request.job.input, format };
      try {
        const buffer = message.input.halo.buffer;
        slot.worker.postMessage(message, [buffer]);
        if (buffer.byteLength !== 0) throw new Error('Terrain halo ownership was not transferred');
      } catch (error) {
        close(new Error('Terrain worker dispatch failed', { cause: error }));
        return;
      }
    }
  }

  function receive(slot: Slot, reply: Reply) {
    if (closed) return;
    if (!slot.ready) {
      if (reply.type !== 'ready' || reply.buffer.byteLength !== 1 || new Uint8Array(reply.buffer)[0] !== 41) {
        close(new Error('Terrain worker transfer handshake failed'));
        return;
      }
      slot.ready = true;
      if (slots.every(item => item.ready)) { clearTimeout(handshake); resolveReady(performance.now() - initiatedAt); }
      return;
    }
    const request = slot.work;
    if (reply.type === 'ready' || !request || reply.id !== request.id) {
      close(new Error('Unexpected terrain worker reply'));
      return;
    }
    if (reply.type === 'error') { close(new Error(reply.message)); return; }
    clearTimeout(slot.deadline);
    const receivedAt = performance.now();
    try {
      if (reply.buffer.byteLength > reserveMeshBytes(request.job.input.side, format)) throw new Error('Terrain worker output byte limit exceeded');
      peakDecodeBytes = Math.max(peakDecodeBytes, reply.buffer.byteLength);
      const limit = maxQuads(request.job.input.side, format);
      const geometry = format === 'legacy' ? unpackMesh(reply.buffer, limit) : readMeshBuffers(reply.buffer, limit);
      request.resolve({ geometry, work: reply.work, packMs: reply.packMs, materializeMs: performance.now() - receivedAt,
        dispatchAt: request.dispatchAt!, receivedAt, outputTransferBytes: reply.buffer.byteLength,
        writer: { ...reply.writer, receiverCopiedBytes: format === 'legacy' ? reply.buffer.byteLength : 0 },
        pendingChunks: request.pendingChunks!, pendingBytes: request.pendingBytes! });
    } catch (error) {
      close(new Error('Terrain worker returned an invalid mesh', { cause: error }));
      return;
    }
    admitted--;
    admittedBytes -= request.job.inputBytes;
    slot.work = undefined;
    dispatch();
  }

  try {
    for (let index = 0; index < count; index++) {
      const worker = new Worker(new URL('./meshing-worker.ts', import.meta.url), { type: 'module' });
      const slot: Slot = { worker, ready: false };
      slots.push(slot);
      worker.onmessage = (event: MessageEvent<Reply>) => receive(slot, event.data);
      worker.onerror = event => {
        event.preventDefault();
        close(new Error(event.message || 'Terrain worker failed'));
      };
      worker.onmessageerror = () => close(new Error('Could not decode terrain worker reply'));
      const buffer = new Uint8Array([41]).buffer;
      worker.postMessage({ type: 'ping', buffer } satisfies Request, [buffer]);
      if (buffer.byteLength !== 0) throw new Error('Transferable ArrayBuffer is unavailable');
    }
  } catch (error) {
    close(new Error('Could not initialize terrain workers', { cause: error }));
  }

  return {
    ready,
    get closed() { return closed; },
    get size() { return slots.length; },
    get peakDecodeBytes() { return peakDecodeBytes; },
    submit(jobs: readonly Prepared[]) {
      if (closed) throw fault;
      const bytes = jobs.reduce((sum, job) => sum + job.inputBytes, 0);
      if (admitted + jobs.length > MAX_JOBS || admittedBytes + bytes > MAX_INPUT_BYTES) {
        throw new Error('Terrain worker queue budget exceeded');
      }
      admitted += jobs.length;
      admittedBytes += bytes;
      queuedBytes += bytes;
      const result = jobs.map(job => new Promise<MeshResult>((resolve, reject) => {
        waiting.push({ id: ++nextId, job, resolve, reject });
      }));
      dispatch();
      return Promise.all(result);
    },
    close,
  };
}
