import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';
import { SpatialHashXZ } from '@voxkera/engine-terrain';
import { collectRigMeshes } from '@voxkera/voxel-babylon';
import { createAssetFamilies } from '../../examples/asset-game/src/asset-family.ts';

const canvas = document.querySelector('#world');
const engine = new Engine(canvas, true);
const scene = new Scene(engine);
const camera = new ArcRotateCamera('world-view', -Math.PI / 2, 1.15, 32, Vector3.Zero(), scene);
new HemisphericLight('light', Vector3.Up(), scene);
const roles = { clips: ['scan', 'flap', 'alert'], sockets: ['chest-effect'] };
const frame = () => new Promise(resolve => scene.onAfterRenderObservable.addOnce(resolve));
let run;
let lastFrame;
engine.runRenderLoop(() => {
  scene.render();
  const now = performance.now();
  if (run && lastFrame !== undefined) run.frames.push(now - lastFrame);
  lastFrame = now;
});

function createRun(settings) {
  const { zones, policy, fixture, actorsPerZone } = settings;
  const scope = new AbortController();
  const idleBytes = (policy === 'actual' ? 8 : 4) * 1024 * 1024;
  const assets = createAssetFamilies(scene, template => template.dispose(), idleBytes, 2);
  const spatial = new SpatialHashXZ(8);
  const ground = [];
  for (const zone of zones) {
    spatial.insert(zone);
    const tile = CreateGround(zone.id, { width: 27, height: 27 }, scene);
    tile.position.set(zone.x, 0, zone.z);
    ground.push(tile);
  }
  const loaded = new Map(), pending = new Map();
  const transitions = [], requests = [], frames = [];
  const maxCached = policy === 'actual' ? 1 : 4;
  let visible = [], active, generation = 0, peakGeometry = 0, peakPending = 0;
  let movement = Promise.resolve();
  let failure;

  function observe() {
    peakGeometry = Math.max(peakGeometry, assets.stats().geometryBytes);
    peakPending = Math.max(peakPending, pending.size);
  }

  function ensure(zone, priority) {
    const cached = loaded.get(zone.id);
    if (cached) {
      loaded.delete(zone.id);
      loaded.set(zone.id, cached);
      return Promise.resolve(cached);
    }
    if (pending.has(zone.id)) {
      const request = pending.get(zone.id);
      if (priority === 'demand') request.priority = 'demand';
      return request.promise;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, scope.signal]);
    const entry = { controller, priority, promise: null };
    const stages = {};
    const record = { zone: zone.id, priority, start: performance.now(), stages, bytes: 0 };
    requests.push(record);
    const begin = (async () => {
      try {
        const response = await fetch(`/assets/${fixture}/${zone.hash}`, { cache: 'no-store', signal });
        if (!response.ok) throw new Error(`Fixture HTTP ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== zone.bytes) throw new Error('Invalid fixture length');
        record.bytes = bytes.length;
        stages.fetched = performance.now();
        const lease = await assets.acquire(bytes, roles, signal, phase => {
          stages[phase] = performance.now();
        }, zone.hash);
        if (signal.aborted) {
          lease.release();
          signal.throwIfAborted();
        }
        loaded.set(zone.id, lease);
        record.complete = performance.now();
        observe();
        return lease;
      } catch (error) {
        if (!signal.aborted) throw error;
        record.cancelled = true;
        return null;
      } finally { pending.delete(zone.id); }
    })();
    entry.promise = begin;
    pending.set(zone.id, entry);
    observe();
    return begin;
  }

  function trim() {
    if (policy === 'eager') return;
    for (const [id, lease] of loaded) {
      if (loaded.size <= maxCached) break;
      if (id === active?.id) continue;
      lease.release();
      loaded.delete(id);
    }
  }

  async function eager() {
    if (policy !== 'eager') return;
    for (let i = 0; i < zones.length; i += 3) {
      await Promise.all(zones.slice(i, i + 3).map(zone => ensure(zone, 'eager')));
    }
  }

  const start = performance.now();
  const initial = eager();
  async function go(index, timestamp) {
    const position = zones[index];
    if (!position || scope.signal.aborted) return;
    const mine = ++generation;
    const matches = spatial.query(position.x, position.z, 1).filter(zone =>
      Math.hypot(zone.x - position.x, zone.z - position.z) <= zone.radius);
    if (matches.length !== 1 || matches[0].id !== position.id) throw new Error('Spatial demand mismatch');
    const target = matches[0];
    const previous = active;
    const request = { zone: target.id, input: timestamp, start: performance.now(), mine };
    transitions.push(request);
    for (const [id, item] of pending) {
      if (id !== target.id && item.priority !== 'eager') item.controller.abort();
    }
    await initial;
    if (mine !== generation) return;
    const lease = await ensure(target, 'demand');
    if (mine !== generation || !lease) return;
    const actors = [];
    for (let i = 0; i < actorsPerZone; i++) {
      const actor = lease.template.instantiate();
      actor.root.position.set(target.x + (i % 8 - 3.5) * 1.55, .4, target.z + (Math.floor(i / 8) - 2) * 1.7);
      actors.push(actor);
      if ((i + 1) % 8 === 0 && i < actorsPerZone - 1) await frame();
      if (mine !== generation || scope.signal.aborted) {
        actors.forEach(actor => actor.dispose());
        return;
      }
    }
    for (const actor of visible) actor.dispose();
    visible = actors;
    active = target;
    camera.setTarget(new Vector3(target.x, .7, target.z));
    request.published = performance.now();
    while (!scene.isReady() && mine === generation) await frame();
    await frame();
    if (mine !== generation || scope.signal.aborted) return;
    const activeMeshes = scene.getActiveMeshes();
    const meshSet = new Set(activeMeshes.data.slice(0, activeMeshes.length));
    if (!actors.every(actor => collectRigMeshes(actor.root).some(mesh => meshSet.has(mesh)))) {
      throw new Error('An active actor was missing from the rendered scene');
    }
    request.ready = performance.now();
    request.readyActors = actors.length;
    request.hash = lease.hash;
    document.querySelector('#zone-state').value = target.id;
    observe();
    trim();
    const direction = previous ? target.index - previous.index : 1;
    const step = policy === 'ring' ? 1 : Math.abs(direction) === 1 ? direction : 0;
    const next = zones[target.index + step];
    if ((policy === 'ring' || policy === 'predictive') && step && next && !loaded.has(next.id)) {
      void ensure(next, 'speculative').then(trim).catch(error => { failure = String(error); });
    }
  }

  return {
    frames,
    move(index, timestamp) {
      const job = go(index, timestamp).catch(error => { failure = String(error); });
      movement = Promise.all([movement, job]);
    },
    state() { return { transitions, requests, frames, failure, start, peakGeometry, peakPending, assets: assets.stats() }; },
    async close() {
      scope.abort();
      generation++;
      await Promise.allSettled([movement, initial, ...[...pending.values()].map(item => item.promise)]);
      visible.forEach(actor => actor.dispose());
      for (const lease of loaded.values()) lease.release();
      ground.forEach(tile => tile.dispose());
      assets.close();
      return assets.stats();
    },
  };
}

window.addEventListener('keydown', event => {
  if (event.isTrusted && !event.repeat && /^Key[A-L]$/.test(event.code)) {
    run?.move(event.code.charCodeAt(3) - 65, event.timeStamp);
  }
});
window.__h33 = {
  start(settings) { lastFrame = undefined; run = createRun(settings); },
  state() { return run.state(); },
  async close() { const state = await run.close(); run = undefined; return state; },
};
