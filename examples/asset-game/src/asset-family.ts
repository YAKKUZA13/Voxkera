import type { Scene } from '@babylonjs/core/scene.js';
import { loadCharacterRecipe, CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate, createRuntimeModelPipeline, getCharacterTemplateFootprint,
  type CharacterTemplate, type RuntimeModelPipeline, type RuntimeRoles } from '@voxkera/voxel-babylon';

export const MAX_ASSET_BYTES = 1_000_000;
const meshingVersion = 'greedy-v1';
const placement = { normalization: 'height', targetHeight: 1, origin: 'center' } as const;
type Roles = RuntimeRoles;
type Family = { hash: string; name: string; partCount: number; template: CharacterTemplate;
  geometryBytes: number; cpuComponents: number; weight: number };
export type AssetLease = Family & { release(): void };
type Entry = { family?: Family; refs: number; key: string };
type Pending = { controller: AbortController; ready: Promise<Family>; entry: Entry };
const cancelled = () => new DOMException('Asset load cancelled', 'AbortError');

function readAsset(bytes: Uint8Array, roles: Roles, stage?: (phase: string) => void) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  stage?.('decoded');
  if (text.length > CHARACTER_LIMITS.jsonChars) throw new Error('Asset exceeds source ceiling');
  const loaded = loadCharacterRecipe(text);
  if (!loaded.ok) throw new Error(loaded.errors.map(e => `${e.path} [${e.code}]: ${e.message}`).join('\n'));
  for (const id of roles.clips) if (!loaded.recipe.clips.some(c => c.id === id)) throw new Error(`This game needs clip '${id}'`);
  for (const id of roles.sockets) if (!loaded.recipe.sockets.some(s => s.id === id)) throw new Error(`This game needs point '${id}'`);
  stage?.('validated');
  return loaded.recipe;
}

function buildFamily(scene: Scene, recipe: ReturnType<typeof readAsset>, sourceBytes: number, hash: string,
  stage?: (phase: string) => void): Family {
  const compiled = compileCharacterAsset(recipe);
  if (!compiled.ok) throw new Error(compiled.errors.map(e => `${e.path}: ${e.message}`).join('\n'));
  stage?.('compiled');
  const template = createCharacterAssetTemplate(scene, compiled.asset, placement);
  return loadedFamily(template, recipe.id, recipe.parts.length, hash, sourceBytes, stage);
}

function loadedFamily(template: CharacterTemplate, name: string, partCount: number, hash: string, sourceBytes: number,
  stage?: (phase: string) => void): Family {
  const { geometryBytes, cpuComponents } = getCharacterTemplateFootprint(template);
  stage?.('template-created');
  return { hash, name, partCount, template, geometryBytes, cpuComponents,
    weight: geometryBytes + 8 * cpuComponents + sourceBytes };
}

function waitForFamily(ready: Promise<Family>, signal: AbortSignal) {
  return new Promise<Family>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    const remove = () => signal.removeEventListener('abort', abort);
    void ready.then(value => { remove(); resolve(value); }, error => { remove(); reject(error); });
  });
}

export function createAssetFamilies(scene: Scene, retire: (template: CharacterTemplate) => void, idleBytes = 0,
  runtimeWorkers?: 2 | 4) {
  const entries = new Map<string, Entry>(), pending = new Map<string, Pending>();
  const counters = { builds: 0, hits: 0, joined: 0, evictions: 0, aborted: 0 };
  let closed = false, inFlight = 0;
  const maxIdleEntries = 8, maxPending = 4;
  let pipeline: RuntimeModelPipeline | undefined;
  const runtimeJobs: { hash: string; timings: Awaited<ReturnType<RuntimeModelPipeline['create']>>['timings'] }[] = [];

  function evict(entry: Entry) {
    entries.delete(entry.key);
    if (entry.family) {
      retire(entry.family.template);
      entry.family = undefined;
      counters.evictions++;
    }
  }

  function trim() {
    const idle = [...entries.values()].filter(entry => entry.refs === 0);
    let bytes = idle.reduce((total, entry) => total + entry.family!.weight, 0);
    // Map order tracks when the last lease was released.
    while (idle.length && (closed || bytes > idleBytes || idle.length > maxIdleEntries)) {
      const entry = idle.shift()!;
      bytes -= entry.family!.weight;
      evict(entry);
    }
  }

  function unpin(entry: Entry) {
    entry.refs--;
    if (entry.refs) return;
    const job = pending.get(entry.key);
    if (job?.entry === entry) {
      pending.delete(entry.key);
      job.controller.abort(cancelled());
      counters.aborted++;
    }
    if (entry.family) {
      // Releasing the last lease starts a fresh LRU interval.
      entries.delete(entry.key);
      entries.set(entry.key, entry);
      trim();
    }
  }

  function lease(entry: Entry): AssetLease {
    let released = false;
    return { ...entry.family!, release() {
      if (released) return;
      released = true;
      unpin(entry);
    } };
  }

  function start(entry: Entry, bytes: Uint8Array<ArrayBuffer>, roles: Roles, hash: string, stage?: (phase: string) => void): Pending {
    const controller = new AbortController();
    inFlight++;
    // Yield to the next task so a replacement or teardown can cancel before voxel expansion.
    const ready = new Promise<void>((resolve, reject) => {
      const handle = setTimeout(() => {
        controller.signal.removeEventListener('abort', abort);
        resolve();
      }, 0);
      const abort = () => { clearTimeout(handle); reject(controller.signal.reason); };
      controller.signal.addEventListener('abort', abort, { once: true });
    }).then(async () => {
      controller.signal.throwIfAborted();
      if (scene.isDisposed) throw cancelled();
      let family: Family;
      const recipe = runtimeWorkers ? undefined : readAsset(bytes, roles, stage);
      // The recipe's own ceilings provide a bounded small-operation path after validation.
      if (runtimeWorkers || (typeof Worker === 'function' && recipe &&
        (recipe.budget.maxCandidateCells > 8_192 || recipe.budget.maxVoxels > 2_048))) {
        pipeline ??= createRuntimeModelPipeline(scene, { workers: runtimeWorkers });
        const built = await pipeline.create(bytes, { template: placement, signal: controller.signal, roles });
        if (controller.signal.aborted || closed || scene.isDisposed) {
          built.template.dispose();
          controller.signal.throwIfAborted();
          throw cancelled();
        }
        runtimeJobs.push({ hash, timings: built.timings });
        if (runtimeJobs.length > 8) runtimeJobs.shift();
        family = loadedFamily(built.template, built.id, built.partCount, hash, bytes.byteLength, stage);
      } else family = buildFamily(scene, recipe!, bytes.byteLength, hash, stage);
      counters.builds++;
      entry.family = family;
      entries.set(entry.key, entry);
      return family;
    }).finally(() => {
      if (pending.get(entry.key)?.entry === entry) pending.delete(entry.key);
      inFlight--;
    });
    void ready.catch(() => {});
    return { controller, ready, entry };
  }

  return {
    async acquire(bytes: Uint8Array, roles: Roles, signal: AbortSignal, stage?: (phase: string) => void, expectedHash?: string) {
      if (bytes.byteLength > MAX_ASSET_BYTES) throw new Error('Asset exceeds 1 MB');
      signal.throwIfAborted();
      if (closed) throw cancelled();
      const snapshot = new Uint8Array(bytes);
      const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', snapshot))].map(v => v.toString(16).padStart(2, '0')).join('');
      signal.throwIfAborted();
      if (closed || scene.isDisposed) throw cancelled();
      if (expectedHash !== undefined && expectedHash !== hash) throw new Error('Asset SHA-256 mismatch');
      stage?.('hashed');
      // The digest covers the exact source, including palette and material parameters.
      const key = JSON.stringify([hash, meshingVersion, placement, [...roles.clips].sort(), [...roles.sockets].sort()]);
      const hit = entries.get(key);
      if (hit) {
        hit.refs++;
        counters.hits++;
        stage?.('cache-hit');
        return lease(hit);
      }
      let job = pending.get(key);
      if (job) {
        counters.joined++;
        stage?.('cache-joined');
      } else {
        if (inFlight >= maxPending) throw new Error('Too many asset builds');
        const entry = { refs: 0, key };
        job = start(entry, snapshot, roles, hash, stage && (phase => { if (!signal.aborted) stage(phase); }));
        pending.set(key, job);
      }
      const entry = job.entry;
      entry.refs++;
      try {
        await waitForFamily(job.ready, AbortSignal.any([signal, job.controller.signal]));
        signal.throwIfAborted();
        if (closed) throw cancelled();
        return lease(entry);
      } catch (error) {
        unpin(entry);
        throw error;
      }
    },
    close() {
      closed = true;
      pipeline?.dispose();
      for (const job of pending.values()) job.controller.abort(cancelled());
      counters.aborted += pending.size;
      pending.clear();
      trim();
    },
    stats() {
      const owned = [...entries.values()];
      return { ...counters, inFlight, pending: pending.size, entries: owned.length,
        ...(pipeline && { runtime: pipeline.status(), runtimeJobs: runtimeJobs.slice() }),
        leases: owned.reduce((total, entry) => total + entry.refs, 0),
        instances: owned.reduce((total, entry) => total + entry.family!.template.liveInstances, 0),
        geometryBytes: owned.reduce((total, entry) => total + entry.family!.geometryBytes, 0),
        cpuComponents: owned.reduce((total, entry) => total + entry.family!.cpuComponents, 0),
        idleBytes: owned.reduce((total, entry) => total + (entry.refs ? 0 : entry.family!.weight), 0) };
    },
  };
}
