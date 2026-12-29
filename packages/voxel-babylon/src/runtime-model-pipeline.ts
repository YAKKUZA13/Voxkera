import type { RuntimeModelCache } from './runtime-model-cache.js';
import type { CharacterLodOptions } from './character-lod.js';
import { snapshotGeometry, type RuntimeGeometry } from './runtime-model-work.js';
export { createRuntimeModelCache, precompileRuntimeModel, type RuntimeModelCache, type RuntimeModelArtifact } from './runtime-model-cache.js';
export type { RuntimeGeometry } from './runtime-model-work.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { PreparationPolicy, PreparationPriority, PublicationPolicy } from '@voxkera/voxel-core';
import { characterTemplateScene, publishPreparedCharacter, stageCharacterInstance } from './character-template.js';
import type { CharacterInstance, CharacterInstantiateOptions, CharacterTemplate,
  CharacterVector } from './character-types.js';
import { createRuntimePublication } from './runtime-model-publication.js';
import { createRuntimeComputeManager, runtimeModelBackendAvailable, type RuntimeModelComputeBackend } from './runtime-compute-manager.js';
import type { RuntimeRoles } from './runtime-model-work.js';
import type { RuntimeWasmKernels } from './runtime-rust-kernel.js';

export { RuntimeModelQuotaError } from './runtime-model-quota.js';
export { runtimeModelBackends } from './runtime-compute-manager.js';
export type { RuntimeModelComputeBackend } from './runtime-compute-manager.js';
export type { RuntimeRoles } from './runtime-model-work.js';
export type { RuntimeWasmBackend, RuntimeWasmKernels } from './runtime-rust-kernel.js';

export interface RuntimeModelPipelineOptions {
  readonly cache?: RuntimeModelCache;
  readonly workers?: 1 | 2 | 4;
  readonly frameBudgetMs?: number;
  readonly maxModelBytes?: number;
  readonly maxPreparedBytes?: number;
  readonly maxSourceBytes?: number;
  readonly maxQueuedJobs?: number;
  /** Optional same-origin URL for the packaged runtime-model-worker.js. */
  readonly workerUrl?: string | URL;
  readonly wasmKernels?: RuntimeWasmKernels;
  readonly preparation?: PreparationPolicy<RuntimeModelComputeBackend>;
  readonly publication?: PublicationPolicy;
}

export interface RuntimeModelRequest {
  readonly template?: CharacterLodOptions;
  readonly geometry?: RuntimeGeometry;
  readonly roles?: RuntimeRoles;
  readonly signal?: AbortSignal;
  readonly backend?: RuntimeModelComputeBackend;
  readonly priority?: PreparationPriority;
  /** Main-thread generation predicate checked before each publication step. */
  readonly isCurrent?: () => boolean;
}

export interface RuntimeModelBatchRequest extends RuntimeModelRequest {
  readonly id: string;
  readonly source: Uint8Array;
  readonly dependsOn?: readonly string[];
}

export interface RuntimeModelSpawn {
  readonly options?: CharacterInstantiateOptions;
  readonly position?: CharacterVector;
}

const cancelled = () => new DOMException('Runtime model pipeline was disposed', 'AbortError');
const stale = () => new DOMException('Runtime model generation is stale', 'AbortError');
const MiB = 1024 * 1024;
type SourceOwnership = 'snapshot' | 'owned' | 'transfer';

function positiveInteger(value: number, name: string) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive safe integer`);
}

function dependencyLevels(requests: readonly RuntimeModelBatchRequest[]) {
  const pending = new Map(requests.map(request => [request.id, request]));
  if (pending.size !== requests.length || pending.has('')) throw new TypeError('Batch IDs must be nonempty and unique');
  for (const request of requests) {
    if (request.dependsOn?.some(id => !pending.has(id))) throw new TypeError('Unknown batch dependency');
  }
  const levels: RuntimeModelBatchRequest[][] = [];
  const ready = new Set<string>();
  while (pending.size) {
    const level = [...pending.values()].filter(request => request.dependsOn?.every(id => ready.has(id)) ?? true);
    if (!level.length) throw new TypeError('Cyclic model batch dependencies');
    for (const request of level) {
      pending.delete(request.id);
      ready.add(request.id);
    }
    levels.push(level);
  }
  return levels;
}

/** Scene-owned scheduling. Completed templates and actors belong to the caller. */
export function createRuntimeModelPipeline(scene: Scene, options: RuntimeModelPipelineOptions = {}) {
  if (scene.isDisposed) throw cancelled();
  const defaultBackend = options.preparation?.backend ??
    (runtimeModelBackendAvailable('worker-transfer') ? 'worker-transfer' : 'typescript');
  const wasmKernels = options.wasmKernels ? { ...options.wasmKernels } : undefined;
  if (typeof requestAnimationFrame !== 'function' || !runtimeModelBackendAvailable(defaultBackend, wasmKernels)) {
    throw new Error('Runtime model pipeline requires a supported preparation backend and requestAnimationFrame');
  }
  const { workers = 2, maxModelBytes = 8 * MiB, maxPreparedBytes = 32 * MiB,
    maxSourceBytes = MiB, maxQueuedJobs = 32, workerUrl } = options;
  const frameBudgetMs = options.publication?.frameBudgetMs ?? options.frameBudgetMs ?? 4;
  const maxQueuedSteps = options.publication?.maxQueuedSteps;
  if (workers !== 1 && workers !== 2 && workers !== 4) throw new RangeError('workers must be 1, 2 or 4');
  if (!Number.isFinite(frameBudgetMs) || frameBudgetMs <= 0) throw new RangeError('frameBudgetMs must be positive and finite');
  positiveInteger(maxModelBytes, 'maxModelBytes');
  positiveInteger(maxPreparedBytes, 'maxPreparedBytes');
  positiveInteger(maxSourceBytes, 'maxSourceBytes');
  positiveInteger(maxQueuedJobs, 'maxQueuedJobs');
  if (maxQueuedSteps !== undefined) positiveInteger(maxQueuedSteps, 'maxQueuedSteps');
  if (maxModelBytes > maxPreparedBytes) throw new RangeError('maxModelBytes exceeds maxPreparedBytes');
  const lifetime = new AbortController();
  const compute = createRuntimeComputeManager({ workers, maxModelBytes, maxPreparedBytes,
    maxSourceBytes, maxQueuedJobs, workerUrl, wasmKernels, cache: options.cache }, lifetime.signal);
  const publication = createRuntimePublication({ frameBudgetMs, maxQueuedSteps });
  let spawns = 0, batches = 0, batchSourceBytes = 0;
  const observer = scene.onDisposeObservable.addOnce(dispose);

  function dispose() {
    if (lifetime.signal.aborted) return;
    scene.onDisposeObservable.remove(observer);
    lifetime.abort(cancelled());
  }

  const withLifetime = (signal?: AbortSignal) =>
    signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;

  const assertCurrent = (signal: AbortSignal, isCurrent?: () => boolean) => {
    signal.throwIfAborted();
    if (isCurrent && !isCurrent()) throw stale();
  };

  async function create(source: Uint8Array, request: RuntimeModelRequest, ownership: SourceOwnership) {
    const signal = withLifetime(request.signal);
    const isCurrent = request.isCurrent;
    assertCurrent(signal, isCurrent);
    const templateOptions = structuredClone(request.template ?? {});
    // RC-02 skips rigid merging when initially transparent. A merged packet
    // cannot be split during publication, so select the unmerged key first.
    const materials = templateOptions.materials;
    const transparent = templateOptions.compactMaterials && request.geometry?.kind === 'rigid' &&
      ((materials?.all?.alpha ?? 1) !== 1 || Object.values(materials?.palette ?? {}).some(m => (m.alpha ?? 1) !== 1));
    const skipped = transparent ? snapshotGeometry(request.geometry) : undefined;
    const result = await compute.prepare(source, {
      signal, ownership, backend: request.backend ?? defaultBackend,
      priority: request.priority, roles: structuredClone(request.roles), geometry: transparent ? undefined : request.geometry,
    });
    try {
      assertCurrent(signal, isCurrent);
      const { packet } = result;
      if (skipped?.kind === 'rigid') {
        const ids = new Set(packet.rig.parts.map(p => p.id));
        if (skipped.leaves.some(id => !ids.has(id))) throw new Error('Expected known rigid part ids');
        packet.rigid = { merged: [], skipped: skipped.leaves.map(part => ({ part, reason: 'transparent' })) };
      }
      let submitMs = 0, publishWaitMs = 0;
      const template = await publishPreparedCharacter(scene, packet, templateOptions, signal, work => {
        const waitingAt = performance.now();
        return publication.submit(() => {
          assertCurrent(signal, isCurrent);
          const start = performance.now();
          publishWaitMs += start - waitingAt;
          work();
          submitMs += performance.now() - start;
        }, signal);
      });
      try { assertCurrent(signal, isCurrent); }
      catch (error) { template.dispose(); throw error; }
      return { template, id: packet.rig.id, partCount: packet.rig.parts.length,
        lod: packet.lod, rigid: packet.rigid, timings: {
        cache: result.cache, cacheKey: result.cacheKey, cacheMs: result.cacheMs,
        ...packet.metrics, compileMs: packet.compileMs, meshMs: packet.meshMs, packMs: packet.packMs,
        inputBytes: result.inputBytes, outputBytes: result.byteLength, geometryBytes: packet.geometryBytes,
        metadataBytes: packet.metadataBytes, transportMs: result.transportMs, queueMs: result.queueMs,
        dispatchedAt: result.dispatchedAt, preparedAt: result.preparedAt, submitMs, publishWaitMs,
        backend: result.backend,
        kernel: packet.kernel,
      } };
    } finally { result.release(); }
  }

  return {
    status() { return { ...compute.status(), spawning: spawns, batches, batchSourceBytes, publication: publication.status() }; },
    dispose,
    create(source: Uint8Array, request: RuntimeModelRequest = {}) { return create(source, request, 'snapshot'); },
    /** Detaches the supplied ArrayBuffer on admission, including time queued before a worker is available. */
    async createTransferred(source: ArrayBuffer, request: RuntimeModelRequest = {}) {
      return create(new Uint8Array(source), request, 'transfer');
    },
    async createBatch(requests: readonly RuntimeModelBatchRequest[], external?: AbortSignal) {
      const abort = new AbortController();
      const signal = withLifetime(external ? AbortSignal.any([external, abort.signal]) : abort.signal);
      signal.throwIfAborted();
      const bytes = requests.reduce((sum, entry) => sum + entry.source.byteLength, 0);
      if (requests.length > maxQueuedJobs || batches >= maxQueuedJobs ||
          requests.some(entry => entry.source.byteLength > maxSourceBytes) ||
          batchSourceBytes + bytes > maxSourceBytes * maxQueuedJobs) {
        throw compute.quota('Runtime model batch input budget exceeded');
      }
      const levels = dependencyLevels(requests.map(({ source, dependsOn, roles, template, ...entry }) => ({
        ...entry, source: new Uint8Array(source), dependsOn: dependsOn?.slice(),
        roles: structuredClone(roles), template: structuredClone(template), geometry: structuredClone(entry.geometry),
      })));
      const results = new Map<string, Awaited<ReturnType<typeof create>>>();
      batches++;
      batchSourceBytes += bytes;
      try {
        for (const level of levels) {
          // Keep the existing per-pipeline queue and lane admission policy.
          for (let offset = 0; offset < level.length; offset += workers) {
            const settled = await Promise.allSettled(level.slice(offset, offset + workers).map(async entry => {
              const entrySignal = entry.signal ? AbortSignal.any([signal, entry.signal]) : signal;
              try {
                results.set(entry.id, await create(entry.source, { ...entry, signal: entrySignal }, 'owned'));
              } catch (error) { abort.abort(error); throw error; }
            }));
            const failed = settled.find(item => item.status === 'rejected');
            if (failed) throw signal.reason ?? failed.reason;
          }
        }
        signal.throwIfAborted();
        for (const level of levels) for (const entry of level) assertCurrent(entry.signal ?? signal, entry.isCurrent);
        return requests.map(entry => ({ batchId: entry.id, ...results.get(entry.id)! }));
      } catch (error) {
        results.forEach(result => result.template.dispose());
        throw error;
      } finally {
        batches--;
        batchSourceBytes -= bytes;
      }
    },
    async instantiateBatch(template: CharacterTemplate, requests: readonly RuntimeModelSpawn[], external?: AbortSignal,
      isCurrent?: () => boolean) {
      const signal = withLifetime(external);
      assertCurrent(signal, isCurrent);
      if (characterTemplateScene(template) !== scene) throw new TypeError('Template belongs to a different scene');
      if (requests.length > 256 || spawns >= maxQueuedJobs) throw compute.quota('Runtime instance batch limit exceeded');
      const entries = structuredClone(requests);
      const instances: CharacterInstance[] = [], instanceTimes: number[] = [];
      let publishWaitMs = 0;
      spawns++;
      try {
        for (const { options: instanceOptions, position } of entries) {
          let instanceMs = 0;
          const instance = await stageCharacterInstance(template, instanceOptions, signal, work => {
            const waitingAt = performance.now();
            return publication.submit(() => {
              assertCurrent(signal, isCurrent);
              const startedAt = performance.now();
              publishWaitMs += startedAt - waitingAt;
              work();
              instanceMs += performance.now() - startedAt;
            }, signal);
          });
          instances.push(instance);
          if (position) instance.root.position.set(...position);
          instanceTimes.push(instanceMs);
        }
        if (instances.length) {
          const waitingAt = performance.now();
          await publication.submit(() => {
            assertCurrent(signal, isCurrent);
            publishWaitMs += performance.now() - waitingAt;
            for (const instance of instances) instance.root.setEnabled(true);
          }, signal);
        }
        assertCurrent(signal, isCurrent);
        return { instances, instanceTimes, publishWaitMs };
      } catch (error) {
        instances.forEach(instance => instance.dispose());
        throw error;
      } finally { spawns--; }
    },
  };
}

export type RuntimeModelPipeline = ReturnType<typeof createRuntimeModelPipeline>;
