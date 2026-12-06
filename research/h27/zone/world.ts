import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { CreateGround } from '@babylonjs/core/Meshes/Builders/groundBuilder.js';
import { Scene } from '@babylonjs/core/scene.js';
import { SpatialHashXZ } from '@voxkera/engine-terrain';
import { collectRigMeshes, type CharacterInstance } from '@voxkera/voxel-babylon';
import { createAssetFamilies, type AssetLease } from '../../../examples/asset-game/src/asset-family.js';

type Zone = { id: string; x: number; z: number; radius: number; hash: string; bytes: number };
type Stamp = { zone: string; generation: number; type: string; at: number; bytes?: number; detail?: string; eventAt?: number };
const canvas = document.querySelector<HTMLCanvasElement>('#world')!;
const status = document.querySelector<HTMLOutputElement>('#zone-state')!;
const engine = new Engine(canvas, true);
const scene = new Scene(engine);
const camera = new ArcRotateCamera('world-view', -Math.PI / 2, 1.15, 9, Vector3.Zero(), scene);
new HemisphericLight('light', Vector3.Up(), scene);
const spatial = new SpatialHashXZ<Zone>(8);
const assets = createAssetFamilies(scene, template => template.dispose(), 8 * 1024 * 1024, 2);
const roles = { clips: ['scan', 'flap', 'alert'], sockets: ['chest-effect'] };
type Owned = { zone: Zone; lease: AssetLease; actors: CharacterInstance[] };
let manifest: Zone[] = [];
let current: Owned | undefined;
let generation = 0;
let pending: { zone: Zone; controller: AbortController } | undefined;
let closed = false;
const jobs = new Set<Promise<void>>();
const history: Stamp[] = [];

function frame(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const observer = scene.onAfterRenderObservable.addOnce(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    });
    const abort = () => {
      observer.remove();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

function release(owned?: Owned) {
  owned?.actors.forEach(actor => actor.dispose());
  owned?.lease.release();
}

async function go(index: number, eventAt: number) {
  const destination = manifest[index];
  if (!destination || closed) return;
  const matches = spatial.query(destination.x, destination.z, 1).filter(zone =>
    Math.hypot(zone.x - destination.x, zone.z - destination.z) <= zone.radius);
  if (matches.length !== 1 || matches[0].id !== destination.id) throw new Error('Spatial demand resolved the wrong zone');
  const zone = matches[0], request = ++generation;
  const mark = (type: string, extra?: Pick<Stamp, 'bytes' | 'detail' | 'eventAt'>) =>
    history.push({ zone: zone.id, generation: request, type, at: performance.now(), ...extra });
  pending?.controller.abort();
  const controller = new AbortController();
  pending = { zone, controller };
  mark('request', { eventAt });
  let lease: AssetLease | undefined;
  const actors: CharacterInstance[] = [];
  try {
    const response = await fetch(`/__h27_zone/${zone.id}.json`, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`Zone asset HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== zone.bytes) throw new Error('Unexpected zone source size');
    mark('fetched', { bytes: bytes.length });
    lease = await assets.acquire(bytes, roles, controller.signal, mark, zone.hash);
    controller.signal.throwIfAborted();
    for (const shift of [-1.4, 0, 1.4]) {
      const actor = lease.template.instantiate();
      actors.push(actor);
      actor.root.position.set(zone.x + shift, .9, zone.z);
    }
    release(current);
    current = { zone, lease, actors };
    lease = undefined;
    camera.setTarget(new Vector3(zone.x, .7, zone.z));
    mark('published');
    while (!scene.isReady()) {
      controller.signal.throwIfAborted();
      await frame(controller.signal);
    }
    await frame(controller.signal);
    controller.signal.throwIfAborted();
    const active = scene.getActiveMeshes();
    const visible = new Set(active.data.slice(0, active.length));
    if (!actors.every(actor => collectRigMeshes(actor.root).some(mesh => visible.has(mesh)))) {
      throw new Error('An active zone actor was missing from the rendered scene');
    }
    status.value = zone.id;
    mark('ready');
  } catch (error) {
    if (lease) release({ zone, lease, actors });
    mark(controller.signal.aborted ? 'cancelled' : 'failed', { detail: String(error) });
  } finally {
    if (pending?.controller === controller) pending = undefined;
  }
}

window.addEventListener('keydown', event => {
  if (!event.isTrusted || event.repeat || !/^Digit[1-4]$/.test(event.code)) return;
  const task = go(Number(event.code.at(-1)) - 1, event.timeStamp);
  jobs.add(task);
  void task.finally(() => jobs.delete(task));
});
window.addEventListener('resize', () => engine.resize());
engine.runRenderLoop(() => scene.render());
Object.assign(window, { __h27Zones: {
  start(zones: Zone[]) {
    if (manifest.length) throw new Error('Zone workload is already initialized');
    manifest = zones;
    for (const zone of zones) {
      spatial.insert(zone);
      const ground = CreateGround(zone.id, { width: 7, height: 7 }, scene);
      ground.position.set(zone.x, 0, zone.z);
    }
  },
  state() {
    return { pending: pending?.zone.id ?? null, active: current?.zone.id ?? null,
      hash: current?.lease.hash ?? null, actors: current?.actors.length ?? 0,
      at: performance.now(), frame: scene.getFrameId(), assets: assets.stats(), history: history.slice() };
  },
  async close() {
    closed = true;
    pending?.controller.abort();
    await Promise.allSettled(jobs);
    release(current);
    current = undefined;
    assets.close();
    const final = assets.stats();
    spatial.clear();
    engine.stopRenderLoop();
    scene.dispose();
    engine.dispose();
    return final;
  },
} });
