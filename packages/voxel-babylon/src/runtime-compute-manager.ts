import { cacheAdmission, runtimeKey, type RuntimeModelCache } from './runtime-model-cache.js';
import { checkRoles, runtimePacketVersion, snapshotGeometry, type RuntimeGeometry } from './runtime-model-work.js';
import type { ComputeBackendCapability, PreparationPriority, PreparedResourceLease } from '@voxkera/voxel-core';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';
import type { RuntimePreparation, RuntimeRoles, RuntimeWorkReply, RuntimeWorkRequest } from './runtime-model-work.js';
import type { RuntimeWasmBackend, RuntimeWasmKernels } from './runtime-rust-kernel.js';

export type RuntimeModelComputeBackend = 'typescript' | 'worker-transfer' | 'worker-shared' | RuntimeWasmBackend;
type Lane = { busy: boolean; worker?: Worker };
type Config = {
  workers: number; maxModelBytes: number; maxPreparedBytes: number;
  maxSourceBytes: number; maxQueuedJobs: number; workerUrl?: string | URL;
  wasmKernels?: RuntimeWasmKernels; cache?: RuntimeModelCache;
};
type JobOptions = {
  signal: AbortSignal; roles?: RuntimeRoles; geometry?: RuntimeGeometry;
  backend: RuntimeModelComputeBackend; priority?: PreparationPriority;
  ownership?: 'snapshot' | 'owned' | 'transfer';
};
type Job = { priority: PreparationPriority; receive(lane: Lane): void };
type Result = PreparedResourceLease<RuntimePreparation> & {
  cache: 'hit' | 'miss' | 'off'; cacheKey?: string; cacheMs: number;
  backend: RuntimeModelComputeBackend; inputBytes: number; queueMs: number;
  dispatchedAt: number; preparedAt: number; transportMs: number;
};
const priorities: Record<PreparationPriority, number> = { interactive: 0, normal: 1, background: 2 };
const now = () => performance.timeOrigin + performance.now();

const wasmBackends = ['wasm-scalar', 'wasm-simd', 'wasm-rayon'] as const;
function isWasm(backend: RuntimeModelComputeBackend): backend is RuntimeWasmBackend {
  return backend === 'wasm-scalar' || backend === 'wasm-simd' || backend === 'wasm-rayon';
}
export function runtimeModelBackendAvailable(backend: RuntimeModelComputeBackend, kernels?: RuntimeWasmKernels): boolean {
  if (backend === 'typescript') return true;
  if (typeof Worker !== 'function') return false;
  if (isWasm(backend)) return Boolean(kernels?.[backend]) && typeof WebAssembly === 'object' &&
    (backend !== 'wasm-rayon' || globalThis.crossOriginIsolated === true);
  return backend === 'worker-transfer' || (backend === 'worker-shared' &&
    typeof SharedArrayBuffer === 'function' && globalThis.crossOriginIsolated === true);
}

export function runtimeModelBackends(kernels?: RuntimeWasmKernels): readonly ComputeBackendCapability[] {
  return [
    { id: 'typescript', available: true },
    runtimeModelBackendAvailable('worker-transfer') ? { id: 'worker-transfer', available: true } :
      { id: 'worker-transfer', available: false, reason: 'Worker is unavailable' },
    { id: 'worker-shared', available: runtimeModelBackendAvailable('worker-shared'),
      reason: runtimeModelBackendAvailable('worker-shared') ? undefined : 'Shared recipe input requires Worker and cross-origin isolation' },
    ...wasmBackends.map(id => ({ id, available: runtimeModelBackendAvailable(id, kernels),
      reason: runtimeModelBackendAvailable(id, kernels) ? undefined : 'Requires a compatible configured V05 module in a Worker' })),
    ...(['webgpu', 'arv'] as const)
      .map(id => ({ id, available: false, reason: 'No character preparation adapter registered' })),
  ];
}

/** Owns input snapshots, execution lanes and prepared byte reservations. */
export function createRuntimeComputeManager(config: Config, lifetime: AbortSignal) {
  const { maxModelBytes, maxSourceBytes, maxQueuedJobs } = config;
  const lanes: Lane[] = Array.from({
    length: Math.min(config.workers, Math.floor(config.maxPreparedBytes / maxModelBytes)),
  }, () => ({ busy: false }));
  const waiting: Job[] = [];
  const workerLocation = config.workerUrl?.toString();
  let nextId = 0, workersStarted = 0, workersStopped = 0, preparing = 0, rejectedByQuota = 0;
  let sourceBytes = 0, preparedCount = 0, preparedBytes = 0;
  let peakSourceBytes = 0, peakPreparedBytes = 0, peakPreparedCount = 0, peakWaiting = 0, peakReservedBytes = 0;
  const active = () => lanes.filter(lane => lane.busy).length;
  const costEntry = () => ({ completed: 0, computeMs: 0, queueMs: 0, transportMs: 0,
    transferredBytes: 0, sharedInputBytes: 0 });
  const cost = { typescript: costEntry(), 'worker-transfer': costEntry(), 'worker-shared': costEntry(),
    'wasm-scalar': costEntry(), 'wasm-simd': costEntry(), 'wasm-rayon': costEntry() };

  function quota(message: string) {
    rejectedByQuota++;
    return new RuntimeModelQuotaError(message);
  }

  function stop(lane: Lane) {
    if (!lane.worker) return;
    lane.worker.terminate();
    lane.worker = undefined;
    workersStopped++;
  }
  lifetime.addEventListener('abort', () => lanes.forEach(stop), { once: true });

  function acquire(signal: AbortSignal, priority: PreparationPriority): Lane | Promise<Lane> {
    const available = lanes.find(lane => !lane.busy);
    if (available) {
      available.busy = true;
      peakReservedBytes = Math.max(peakReservedBytes, active() * maxModelBytes);
      return available;
    }
    return new Promise((resolve, reject) => {
      const job = { priority, receive(lane: Lane) { signal.removeEventListener('abort', abort); resolve(lane); } };
      const abort = () => {
        const index = waiting.indexOf(job);
        if (index >= 0) waiting.splice(index, 1);
        reject(signal.reason);
      };
      const index = waiting.findIndex(entry => priorities[entry.priority] > priorities[priority]);
      if (index < 0) waiting.push(job);
      else waiting.splice(index, 0, job);
      peakWaiting = Math.max(peakWaiting, waiting.length);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  function release(lane: Lane) {
    const next = waiting.shift();
    if (next) next.receive(lane);
    else lane.busy = false;
  }

  function dispatchWorker(lane: Lane, source: Uint8Array<ArrayBufferLike>, roles: RuntimeRoles | undefined, signal: AbortSignal,
    backend: RuntimeModelComputeBackend, profile?: RuntimeGeometry) {
    const dispatchedAt = now();
    if (!lane.worker) {
      lane.worker = workerLocation ? new Worker(workerLocation, { type: 'module' }) :
        new Worker(new URL('./runtime-model-worker.js', import.meta.url), { type: 'module' });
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
        const wasmKernel = isWasm(backend) ? {
          backend, url: new URL(config.wasmKernels![backend]!, globalThis.location?.href ?? import.meta.url).href,
        } : undefined;
        const request = { id, source, roles, profile, maxPreparedBytes: maxModelBytes, wasmKernel } satisfies RuntimeWorkRequest;
        if (source.buffer instanceof ArrayBuffer) {
          worker.postMessage(request, [source.buffer]);
          if (source.byteLength !== 0) throw new Error('Recipe ownership did not transfer');
        } else worker.postMessage(request);
      } catch (error) { fail(error); }
    });
  }

  return {
    quota,
    status() {
      const slots = active();
      return { workers: lanes.filter(lane => lane.worker).length, workersStarted, workersStopped,
        active: slots, preparing, waiting: waiting.length, preparedCount, preparedBytes, sourceBytes,
        reservedBytes: slots * maxModelBytes, peakReservedBytes, peakPreparedCount,
        peakPreparedBytes, peakSourceBytes, peakWaiting, rejectedByQuota,
        cost: structuredClone(cost) };
    },
    async prepare(input: Uint8Array, { signal, backend, priority = 'normal', roles, geometry, ownership = 'snapshot' }: JobOptions): Promise<Result> {
      const enqueuedAt = now();
      signal.throwIfAborted();
      if (!runtimeModelBackendAvailable(backend, config.wasmKernels)) {
        throw new Error(`Runtime model backend unavailable: ${backend}`);
      }
      if (!Object.hasOwn(priorities, priority)) throw new RangeError('Invalid preparation priority');
      if (input.byteLength > maxSourceBytes) throw quota(`Recipe exceeds ${maxSourceBytes} source bytes`);
      if (waiting.length >= maxQueuedJobs && lanes.every(lane => lane.busy)) throw quota('Runtime model queue is full');
      const profile = snapshotGeometry(geometry);
      if (profile && isWasm(backend)) throw new Error('Optimized geometry requires a TypeScript or JS worker backend');
      const cache = config.cache && !isWasm(backend) && globalThis.crypto?.subtle ? cacheAdmission(config.cache) : undefined;
      const inputBytes = input.byteLength;
      const source = backend === 'worker-shared' ? new Uint8Array(new SharedArrayBuffer(inputBytes)) :
        ownership === 'snapshot' ? new Uint8Array(input) :
        ownership === 'owned' ? input as Uint8Array<ArrayBuffer> :
          structuredClone(input as Uint8Array<ArrayBuffer>, { transfer: [input.buffer as ArrayBuffer] });
      if (backend === 'worker-shared') {
        source.set(input);
        // The shared snapshot has a single writer. The Worker only reads it after dispatch.
        if (ownership === 'transfer') structuredClone(input.buffer, { transfer: [input.buffer as ArrayBuffer] });
      }
      sourceBytes += inputBytes;
      peakSourceBytes = Math.max(peakSourceBytes, sourceBytes);
      let lane: Lane | undefined, queuedBytes = inputBytes, leased = false;
      try {
        lane = await acquire(signal, priority);
        signal.throwIfAborted();
        const selectedLane = lane;
        const lookupAt = now();
        const key = cache ? await runtimeKey(source, profile) : undefined;
        signal.throwIfAborted();
        let hit: RuntimePreparation | undefined;
        if (cache && key) {
          try { hit = cache.read(key, maxModelBytes); }
          catch (error) {
            if (error instanceof RuntimeModelQuotaError) rejectedByQuota++;
            throw error;
          }
          if (hit) checkRoles(hit.rig, roles);
        }
        let cacheMs = cache ? now() - lookupAt : 0;
        const runScalar = async () => {
          const { prepareRuntimeModel } = await import('./runtime-model-work.js');
          signal.throwIfAborted();
          const dispatchedAt = now();
          try {
            const prepared = prepareRuntimeModel(source, maxModelBytes, roles, undefined, profile);
            return { prepared, dispatchedAt, preparedAt: now(), transportMs: 0 };
          } catch (error) {
            if (error instanceof RuntimeModelQuotaError) rejectedByQuota++;
            throw error;
          }
        };
        preparing++;
        const result = await (async () => {
          try {
            if (hit) return { prepared: hit, dispatchedAt: lookupAt, preparedAt: now(), transportMs: 0 };
            const running = backend === 'typescript' ? runScalar() : dispatchWorker(selectedLane, source, roles, signal, backend, profile);
            sourceBytes -= queuedBytes;
            queuedBytes = 0;
            return await running;
          } finally { preparing--; }
        })();
        signal.throwIfAborted();
        const packet = result.prepared;
        if ((cache || profile) && packet.version !== runtimePacketVersion)
          throw new Error('Incompatible runtime worker packet version');
        if (Boolean(packet.lod) !== (profile?.kind === 'lod') || Boolean(packet.rigid) !== (profile?.kind === 'rigid'))
          throw new Error('Incompatible runtime worker geometry profile');
        const byteLength = packet.geometryBytes + packet.metadataBytes;
        if (byteLength > maxModelBytes) throw quota(`Worker packet exceeds ${maxModelBytes} prepared bytes`);
        const queueMs = (cache ? lookupAt : result.dispatchedAt) - enqueuedAt;
        if (cache && key && !hit) {
          const start = now();
          cache.write(key, packet);
          cacheMs += now() - start;
        }
        if (!hit) {
          const totals = cost[backend];
          totals.completed++;
          totals.computeMs += packet.compileMs + packet.meshMs + packet.packMs;
          totals.queueMs += queueMs;
          totals.transportMs += result.transportMs;
          if (backend === 'worker-transfer' || isWasm(backend)) totals.transferredBytes += inputBytes + packet.geometryBytes;
          else if (backend === 'worker-shared') {
            totals.sharedInputBytes += inputBytes;
            totals.transferredBytes += packet.geometryBytes;
          }
        }
        preparedCount++;
        preparedBytes += byteLength;
        peakPreparedBytes = Math.max(peakPreparedBytes, preparedBytes);
        peakPreparedCount = Math.max(peakPreparedCount, preparedCount);
        leased = true;
        let closed = false;
        return { packet, byteLength, backend, inputBytes, queueMs,
          cache: hit ? 'hit' : cache ? 'miss' : 'off', cacheKey: key, cacheMs,
          dispatchedAt: result.dispatchedAt, preparedAt: result.preparedAt, transportMs: result.transportMs,
          release() {
            if (closed) return;
            closed = true;
            preparedCount--;
            preparedBytes -= byteLength;
            release(selectedLane);
          },
        };
      } finally {
        sourceBytes -= queuedBytes;
        if (lane && !leased) release(lane);
      }
    },
  };
}
