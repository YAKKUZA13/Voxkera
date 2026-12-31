import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Vector3, Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { InstancedMesh } from '@babylonjs/core/Meshes/instancedMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents.js';
import '@babylonjs/core/Culling/ray.js';
import { createVoxelStage, collectRigMeshes, type CharacterTemplate } from '@voxkera/voxel-babylon';
import { createAssetFamilies, MAX_ASSET_BYTES, type AssetLease } from './asset-family.js';
import { RelayGame, cellLocations, relay } from './game-state.js';
import { barriers, sentries } from './arena-layout.js';
import { createReplayTrace } from './replay-trace.js';
import { FixedMovementKeys, FixedRelayFrames, interpolateRelayPose, type RelayInteraction } from './fixed-timestep.js';
import { createTimestepTrace } from './timestep-trace.js';
import './style.css';
const get = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;
const query = new URLSearchParams(location.search);
const sharedCharacters = query.get('character-rendering') === 'instance';
const trace = query.get('replay-trace') === '1' ? createReplayTrace() : undefined;
const fixed = query.get('simulation') === 'fixed';
const requestedRate = Number(query.get('frame-hz'));
const frameInterval = query.get('game-test') === '1' && [30, 60, 120].includes(requestedRate) ? 1000 / requestedRate : 0;
const timestepTrace = trace && frameInterval ? createTimestepTrace(trace) : undefined;
if (trace) Object.assign(window, { __relayTrace: { drain: trace.drain } });
const canvas = get<HTMLCanvasElement>('game'), engine = new Engine(canvas, true, { preserveDrawingBuffer: true });
const scene = new Scene(engine), camera = new ArcRotateCamera('arena-camera', Math.PI / 4, .85, 24, Vector3.Zero(), scene);
camera.attachControl(canvas, true); camera.lowerBetaLimit = .45; camera.upperBetaLimit = 1.3;
camera.inputs.removeByType('ArcRotateCameraKeyboardMoveInput'); // Arrow keys belong to the courier, not the camera.
camera.lowerRadiusLimit = 10; camera.upperRadiusLimit = 40;
const stage = createVoxelStage(scene, camera, { viewHeight: 19, pixelHeight: 0, shadowMapSize: 1024, fillIntensity: .9, keyIntensity: .8 });
stage.fill.diffuse.set(.95, .92, .9); stage.fill.groundColor.set(.25, .22, .22); scene.clearColor = new Color4(28/255, 28/255, 28/255, 1);
function material(name: string, color: string) { const m = new StandardMaterial(name, scene); m.diffuseColor = Color3.FromHexString(color); m.specularColor.setAll(.05); return m; }
const floorMat = material('arena', '#2d282a'), lineMat = material('tile-lines', '#494044'), burgundy = material('relay', '#800020'), stone = material('barriers', '#4b3c42'), dark = material('border', '#201c1e'), gold = material('cell-pads', '#ba8c4b');
function box(name: string, x: number, y: number, z: number, width: number, height: number, depth: number, m: StandardMaterial) { const mesh = MeshBuilder.CreateBox(name, { width, height, depth }, scene); mesh.position.set(x,y,z); mesh.material = m; mesh.isPickable = false; return mesh; }
const floor = box('walkable-floor', 0, -.18, 0, 19, .35, 15, floorMat); floor.isPickable = true; floor.receiveShadows = true;
for (let x = -9; x <= 9; x++) box('tile-x', x + .5, .002, 0, .012, .004, 15, lineMat);
for (let z = -7; z <= 7; z++) box('tile-z', 0, .002, z + .5, 19, .004, .012, lineMat);
for (const x of barriers) { const b = box('barrier', x, .65, 0, 2, 1.3, 3.4, stone); stage.addMesh(b); box('barrier-cap', x, 1.31, 0, 2.04, .08, 3.44, burgundy); }
for (const x of [-9.4,9.4]) box('edge',x,.12,0,.2,.24,15,dark);
for (const z of [-7.4,7.4]) box('edge',0,.12,z,19,.24,.2,dark);
const pad = MeshBuilder.CreateCylinder('relay-pad', { diameter: 2.5, height: .1, tessellation: 8 }, scene); pad.position.set(relay.x,.05,relay.z); pad.material = burgundy; pad.isPickable = false;
const indicators = [-.6,0,.6].map(x => box('relay-charge',x,.16,relay.z-1,.35,.18,.25,dark));
for (const location of cellLocations) box('cell-pad',location.x,.06,location.z,1.3,.12,1.3,gold);
type Actor = ReturnType<CharacterTemplate['instantiate'] | CharacterTemplate['instantiateShared']>;
const actorMeshes = (actor: Actor) => 'meshes' in actor ? actor.meshes : collectRigMeshes(actor.root);
const geometry = (mesh: AbstractMesh) => mesh instanceof InstancedMesh ? mesh.sourceMesh.geometry :
  mesh instanceof Mesh ? mesh.geometry : null;
const spawnActor = (template: CharacterTemplate) =>
  sharedCharacters ? template.instantiateShared() : template.instantiate();
let family: AssetLease | undefined, coreFamily: AssetLease | undefined, actors: Actor[] = [], cores: (Actor | undefined)[] = [];
const retiredActors: Actor[] = [], retiredFamilies: AssetLease[] = [], retiredTemplates: CharacterTemplate[] = [];
const runtimeMode = query.get('game-test') === '1' ? query.get('runtime-model-pipeline') : null;
const families = createAssetFamilies(scene, template => retiredTemplates.push(template),
  query.get('asset-cache') === 'lru' ? 4 * 1024 * 1024 : 0,
  runtimeMode === 'worker-4' ? 4 : runtimeMode === 'worker-2' ? 2 : undefined);
let game = new RelayGame(), disposed = false, contextLost = false, epoch = 0, gesture = 0, currentClip = '', animationTime = 0;
let fixedFrames = fixed ? new FixedRelayFrames(game) : undefined;
let renderedAt: number | undefined, deadline: number | undefined, elapsed = 0, variableTick = 0;
let simulationFrame = { tick: 0, steps: 0, alpha: 0, droppedTicks: 0 };
let viewBase = 19, capturing = false;
let lastPick: {mesh:string|null;x?:number;z?:number} | undefined;
const controller = new AbortController(), keys = new Set<string>();
const fixedKeys = fixed ? new FixedMovementKeys() : undefined;
const seconds = () => performance.now() / 1000;
let importController: AbortController | undefined;
const courierRoles = { clips: ['scan', 'flap', 'alert'], sockets: ['chest-effect'] };
const notice = (message: string) => { get('notice').textContent = message; };
let pendingReadyRender: number | undefined;
let accepted = false;
const pendingInputs: number[] = [];
function resourceCounts() {
  return {
    meshes: scene.meshes.length, nodes: scene.transformNodes.length,
    materials: scene.materials.length, geometries: scene.geometries.length,
    instances: family?.template.liveInstances ?? 0, coreInstances: coreFamily?.template.liveInstances ?? 0,
  };
}
function retireActor(actor: Actor) {
  actor.root.setEnabled(false);
  retiredActors.push(actor);
}
function releaseRetired() {
  for (const actor of retiredActors.splice(0)) actor.dispose();
  for (const owner of retiredFamilies.splice(0)) owner.release();
  for (const template of retiredTemplates.splice(0)) template.dispose();
}
function accept(task: number | undefined) {
  if (!trace || task === undefined || !family) return;
  if (pendingReadyRender !== undefined) trace.mark(pendingReadyRender, 'superseded');
  pendingReadyRender = task;
  accepted = false;
}
function recordFailure(task: number | undefined, current: boolean, error: unknown) {
  if (current) get('load-error').textContent = String(error);
  trace?.mark(task, current ? 'failed' : 'cancelled');
}
function round(next = family) {
  if (!next || !coreFamily || disposed || contextLost) return;
  const nextActors: Actor[] = [], nextCores: Actor[] = [];
  try {
    for (let i = 0; i < 3; i++) {
      const actor = spawnActor(next.template);
      nextActors.push(actor);
      actor.root.scaling.setAll(1.8);
      const spawn = i === 0 ? relay : sentries[i - 1]!;
      actor.root.position.set(spawn.x, .9, spawn.z);
      actorMeshes(actor).forEach(m => { stage.addMesh(m); m.isPickable = false; });
    }
    nextActors[1]!.play('scan');
    nextActors[2]!.play('flap');
    for (const p of cellLocations) {
      const core = spawnActor(coreFamily.template);
      nextCores.push(core);
      core.root.scaling.setAll(.75);
      core.root.position.set(p.x, .5, p.z);
      actorMeshes(core).forEach(m => { stage.addMesh(m); m.isPickable = false; });
    }
  } catch (error) {
    nextActors.forEach(retireActor);
    nextCores.forEach(retireActor);
    throw error;
  }
  actors.forEach(retireActor);
  cores.forEach(core => { if (core) retireActor(core); });
  if (family && family !== next) retiredFamilies.push(family);
  family = next;
  actors = nextActors;
  cores = nextCores;
  game = new RelayGame(); fixedFrames = fixed ? new FixedRelayFrames(game) : undefined;
  gesture = 0; animationTime = 0; currentClip = ''; keys.clear(); fixedKeys?.clear();
  variableTick = 0; renderedAt = deadline = undefined;
  timestepTrace?.reset();
  get('finish').hidden = true; notice('Choose a cell, move close, then interact.'); update();
}
function update() {
  get('score').textContent = String(game.delivered.size); get('cargo').textContent = game.carrying === null ? 'No cell carried' : 'Cell secured';
  get('objective').textContent = game.won ? 'Relay online. Route complete.' : game.carrying === null ? 'Recover an energy cell' : 'Return to the relay';
  indicators.forEach((mesh, i) => { mesh.material = i < game.delivered.size ? gold : dark; });
  get('finish').hidden = !game.won;
}
function showInteraction(action: RelayInteraction, previous: number | null) {
  if (action === 'pickup') { const core = cores[game.carrying!]!; actors[0]!.attach('chest-effect', core.root, 5, core.sockets.get('anchor')); notice('Cell secured. Return to the burgundy relay pad.'); }
  else if (action === 'deliver' || action === 'complete') { retireActor(cores[previous!]!); cores[previous!] = undefined; notice(action === 'complete' ? 'Signal restored.' : 'Cell delivered. Find the next one.'); }
  else notice(game.carrying !== null ? 'Move closer to the relay to deliver.' : 'Move closer to an energy cell.');
  gesture = .8; currentClip = 'alert'; actors[0]!.play('alert', { fadeSeconds: .08 }); update(); canvas.focus();
}
function interact() {
  if (!actors.length) return;
  if (fixedFrames) {
    fixedFrames.queue({ kind: 'interact' }, seconds());
    return;
  }
  const previous = game.carrying;
  showInteraction(game.interact(), previous);
}
get<HTMLButtonElement>('interact').onclick = interact;
function restart() {
  const task = trace?.start('restart');
  round();
  if (actors.length && !contextLost) accept(task);
  else {
    trace?.mark(task, 'cancelled');
    if (!disposed && !contextLost) void bootstrap();
  }
}
get<HTMLButtonElement>('restart').onclick = get<HTMLButtonElement>('play-again').onclick = () => { restart(); canvas.focus(); };
const moveKeys = new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight']);
const gameKeys = new Set([...moveKeys, 'Space','KeyE','KeyR']);
const keyDown = (event: KeyboardEvent) => {
  if (event.target instanceof Element && event.target.closest('input,button,select,textarea')) return;
  if (gameKeys.has(event.code)) {
    event.preventDefault();
    if (trace && !event.repeat && actors.length) pendingInputs.push(trace.start('input', { code: event.code, eventAt: event.timeStamp }));
    if (moveKeys.has(event.code) && !event.repeat && actors.length) {
      fixedKeys?.set(event.code, true, seconds());
      timestepTrace?.input(event, actors[0]!.root.position);
    }
  }
  keys.add(event.code);
  if (!event.repeat && ['Space','KeyE'].includes(event.code)) interact();
  if (!event.repeat && event.code === 'KeyR') restart();
};
const keyUp = (event: KeyboardEvent) => {
  keys.delete(event.code);
  if (moveKeys.has(event.code)) fixedKeys?.set(event.code, false, seconds());
};
const blur = () => { keys.clear(); fixedKeys?.clear(); timestepTrace?.reset(); };
window.addEventListener('keydown', keyDown); window.addEventListener('keyup', keyUp); window.addEventListener('blur', blur);
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-move]')) {
  const code = ({up:'KeyW',down:'KeyS',left:'KeyA',right:'KeyD'} as Record<string,string>)[b.dataset.move!]!;
  b.onpointerdown = e => {
    b.setPointerCapture(e.pointerId); keys.add(code);
    fixedKeys?.set(code, true, seconds());
  };
  b.onpointerup = b.onpointercancel = () => { keys.delete(code); fixedKeys?.set(code, false, seconds()); };
}
const pointer = scene.onPointerObservable.add(info => {
  lastPick = {mesh:`${info.type}:${info.pickInfo?.pickedMesh?.name??'none'}`,x:info.pickInfo?.pickedPoint?.x,z:info.pickInfo?.pickedPoint?.z};
  // Tap events also cover rapid double clicks; POINTERPICK alone suppresses the second order.
  if (![PointerEventTypes.POINTERTAP, PointerEventTypes.POINTERDOUBLETAP].includes(info.type) || !actors.length || info.pickInfo?.pickedMesh !== floor || !info.pickInfo.pickedPoint) return;
  const { x, z } = info.pickInfo.pickedPoint;
  if (fixedFrames) fixedFrames.queue({ kind: 'order', x, z }, seconds());
  else if (!game.order(x, z)) notice('That tile is blocked. Choose an open tile.');
  canvas.focus();
});
function animate(dt: number, moving: boolean) {
  gesture = Math.max(0, gesture-dt); const clip = gesture > 0 ? 'alert' : moving ? 'flap' : 'scan';
  if (clip !== currentClip) { actors[0]!.play(clip, { fadeSeconds: .1 }); currentClip = clip; }
  const events = actors[0]!.advance(dt); animationTime += dt;
  // Engine markers are notifications; pickup/delivery rules live exclusively in RelayGame.
  if (events.some(e => e.type === 'marker')) document.body.dataset.lastMarker = events.filter(e => e.type === 'marker').map(e => e.id).join(',');
  actors[1]!.advance(dt * .7); actors[2]!.advance(dt * 1.1);
  cores.forEach((core,i) => { if (core && i !== game.carrying) core.root.rotation.y += dt * .6; });
}
const observer = scene.onBeforeRenderObservable.add(() => {
  if (!capturing) stage.setViewHeight(viewBase * camera.radius / 24);
  if (!actors.length || (capturing && fixedFrames)) return;
  const forward = camera.target.subtract(camera.position); forward.y = 0; forward.normalize();
  const direction = (active: (key: string) => boolean) => {
    const up = Number(active('KeyW') || active('ArrowUp')) - Number(active('KeyS') || active('ArrowDown'));
    const right = Number(active('KeyD') || active('ArrowRight')) - Number(active('KeyA') || active('ArrowLeft'));
    return { x: forward.x * up + forward.z * right, z: forward.z * up - forward.x * right };
  };
  if (fixedFrames && fixedKeys) {
    const frame = fixedFrames.advance(renderedAt! / 1000, (_, at) => direction(fixedKeys.sample(at)), result => {
      if (result.interaction !== undefined) showInteraction(result.interaction, result.previousCargo);
      else if (!result.accepted) notice('That tile is blocked. Choose an open tile.');
    }, ({ tick, at, dt, moving }) => {
      if (moving) timestepTrace?.simulated(tick, at * 1000);
      animate(dt, moving);
    });
    const { x, z, yaw } = interpolateRelayPose(frame);
    actors[0]!.root.position.set(x, .9, z);
    actors[0]!.root.rotation.y = yaw;
    simulationFrame = frame;
    return;
  }
  const dt = Math.min(frameInterval ? elapsed : engine.getDeltaTime()/1000, .1);
  const previous = { ...game.position }, movement = direction(key => keys.has(key));
  game.step(dt, movement.x, movement.z);
  const dx = game.position.x - previous.x, dz = game.position.z - previous.z, moving = Math.hypot(dx,dz) > .0001;
  actors[0]!.root.position.set(game.position.x,.9,game.position.z);
  if (moving) {
    actors[0]!.root.rotation.y = Math.atan2(dx,dz);
    timestepTrace?.simulated(variableTick + 1, renderedAt!);
  }
  simulationFrame = { tick: ++variableTick, steps: 1, alpha: 0, droppedTicks: 0 };
  animate(dt, moving);
});
const resize = () => { engine.resize(); viewBase = Math.max(19, 21 / Math.max(.3, engine.getRenderWidth()/engine.getRenderHeight())); stage.setViewHeight(viewBase * camera.radius / 24); };
window.addEventListener('resize', resize); resize();
function render() {
  const start = trace || fixed || frameInterval ? performance.now() : 0;
  if (frameInterval) {
    if (deadline !== undefined && start + .05 < deadline) return;
    deadline = deadline === undefined || start - deadline >= frameInterval ? start + frameInterval : deadline + frameInterval;
  }
  elapsed = renderedAt === undefined ? 0 : (start - renderedAt) / 1000;
  renderedAt = start;
  scene.render();
  releaseRetired();
  if (!trace) return;
  const end = trace.frame(start);
  if (timestepTrace && actors.length) {
    const { tick, steps, alpha, droppedTicks } = simulationFrame;
    trace.mark(0, 'simulation-frame', { tick, steps, alpha, droppedTicks }, end);
    timestepTrace.presented(actors[0]!.root.position, tick, end);
  }
  for (const task of pendingInputs) trace.mark(task, 'input-rendered', {}, end);
  pendingInputs.length = 0;
  if (pendingReadyRender !== undefined && family && !accepted) {
    trace.mark(pendingReadyRender, 'accepted', { hash: family.hash, ...resourceCounts() }, end);
    accepted = true;
  }
  if (pendingReadyRender !== undefined && scene.isReady()) {
    trace.mark(pendingReadyRender, 'ready-render', {}, end);
    pendingReadyRender = undefined;
  }
}
engine.runRenderLoop(render);
function beginImport() {
  importController?.abort();
  importController = new AbortController();
  return { ticket: ++epoch, signal: importController.signal };
}
async function load(bytes: Uint8Array, task: number | undefined, { ticket, signal } = beginImport(), expectedHash?: string) {
  get('load-error').textContent = '';
  let next: AssetLease | undefined;
  try {
    if (disposed || contextLost) throw new DOMException('Renderer is unavailable', 'AbortError');
    next = await families.acquire(bytes, courierRoles, signal, trace ? phase => trace.mark(task, phase) : undefined, expectedHash);
    if (disposed || contextLost || ticket !== epoch) { trace?.mark(task, 'cancelled'); return; }
    if (!coreFamily) throw new Error('Relay energy cell asset is unavailable');
    round(next);
    get('asset-name').textContent = next.name; get('asset-hash').textContent = next.hash; document.body.dataset.gameReady = next.hash;
    canvas.focus(); accept(task);
  } catch (e) { recordFailure(task, !disposed && !contextLost && ticket === epoch, e); }
  finally {
    if (next && next !== family) {
      next.release();
      if (disposed || contextLost) releaseRetired();
    }
  }
}
const file = get<HTMLInputElement>('asset-import');
file.onchange = async () => { const selected = file.files?.[0]; file.value = ''; if (!selected) return;
  const request = beginImport();
  const task = trace?.start('import', { bytes: selected.size });
  try {
    if (selected.size > MAX_ASSET_BYTES) throw new Error('Asset exceeds 1 MB');
    const bytes = new Uint8Array(await selected.arrayBuffer());
    if (disposed || request.signal.aborted) { trace?.mark(task, 'cancelled'); return; }
    trace?.mark(task, 'file-read');
    await load(bytes, task, request);
  } catch (e) { recordFailure(task, !disposed && !contextLost && request.ticket === epoch, e); }
};
async function fetchBytes(url: string) { const r = await fetch(url, {signal:controller.signal}); if (!r.ok) throw new Error(`Asset HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()); }
let bootstrapping = false;
async function bootstrap() {
  if (bootstrapping || disposed || contextLost) return;
  bootstrapping = true;
  const task = trace?.start('startup');
  const request = beginImport();
  try {
    const [core, owl] = await Promise.all([fetchBytes('/assets/cell.json'), fetchBytes('/assets/studio-owl.json')]);
    trace?.mark(task, 'assets-fetched', { coreBytes: core.length, courierBytes: owl.length });
    request.signal.throwIfAborted();
    if (!coreFamily) {
      const loaded = await families.acquire(core, { clips: [], sockets: ['anchor'] }, request.signal,
        trace ? phase => trace.mark(task, `core-${phase}`) : undefined);
      if (request.signal.aborted) { loaded.release(); throw request.signal.reason; }
      coreFamily = loaded;
    }
    await load(owl, task, request);
  } catch (error) {
    recordFailure(task, !disposed && !contextLost && !request.signal.aborted, error);
  } finally {
    bootstrapping = false;
    if (!disposed) file.disabled = false;
    if (!family && request.signal.aborted && !contextLost && !disposed && request.ticket === epoch) void bootstrap();
  }
}
void bootstrap();
const lost = engine.onContextLostObservable.add(() => {
  contextLost = true;
  renderedAt = deadline = undefined;
  fixedFrames?.resetClock();
  blur();
  importController?.abort();
  releaseRetired();
});
const restored = engine.onContextRestoredObservable.add(() => {
  contextLost = false;
  renderedAt = deadline = undefined;
  fixedFrames?.resetClock();
  if (!family && !disposed) void bootstrap();
});
function dispose() {
  if (disposed) return;
  const task = trace?.start('dispose', resourceCounts());
  disposed = true; epoch++; controller.abort(); importController?.abort();
  engine.onContextLostObservable.remove(lost); engine.onContextRestoredObservable.remove(restored);
  window.removeEventListener('resize', resize); window.removeEventListener('keydown', keyDown); window.removeEventListener('keyup', keyUp); window.removeEventListener('blur', blur);
  scene.onPointerObservable.remove(pointer); scene.onBeforeRenderObservable.remove(observer); engine.stopRenderLoop();
  actors.forEach(retireActor);
  cores.forEach(core => { if (core) retireActor(core); });
  if (family) retiredFamilies.push(family);
  if (coreFamily) retiredFamilies.push(coreFamily);
  actors = []; cores = []; family = coreFamily = undefined;
  families.close();
  releaseRetired();
  stage.dispose(); scene.dispose(); engine.dispose();
  trace?.mark(pendingReadyRender, 'cancelled');
  timestepTrace?.reset();
  for (const input of pendingInputs) trace?.mark(input, 'cancelled');
  trace?.mark(task, 'disposed', resourceCounts());
  trace?.stop();
}
window.addEventListener('pagehide', dispose, {once:true});
if (query.get('game-test') === '1') Object.assign(window, { __relay: {
  state() {
    const point = actors[0]?.sockets.get('chest-effect'), anchor = game.carrying === null ? undefined : cores[game.carrying]?.sockets.get('anchor'); point?.computeWorldMatrix(true); anchor?.computeWorldMatrix(true);
    const a = actors[0] && actorMeshes(actors[0]), b = actors[1] && actorMeshes(actors[1]);
    return { sourceHash:family?.hash,position:{...game.position},carrying:game.carrying,delivered:[...game.delivered],won:game.won,instances:family?.template.liveInstances,geometryShared:a?.every((m,i)=>b?.[i] && geometry(m)===geometry(b[i]!)),nativeInstances:actors.filter(actor => 'instanced' in actor && actor.instanced).length,partCount:family?.partCount,frames:scene.getFrameId(),ready:!disposed && !contextLost && !retiredActors.length && !retiredFamilies.length && !retiredTemplates.length && scene.isReady(),point:point?.getAbsolutePosition().asArray(),anchor:anchor?.getAbsolutePosition().asArray(),animationTime,clip:currentClip,npcHead:actors[1]?.parts.get('head')?.rotation.asArray(),playerHead:actors[0]?.parts.get('head')?.rotation.asArray(),meshes:scene.meshes.length,nodes:scene.transformNodes.length,materials:scene.materials.length,geometries:scene.geometries.length,camera:{alpha:camera.alpha,beta:camera.beta},lastPick };
  },
  project(x:number,z:number) { const r=canvas.getBoundingClientRect(),p=Vector3.Project(new Vector3(x,0,z),Matrix.Identity(),scene.getTransformMatrix(),camera.viewport.toGlobal(engine.getRenderWidth(),engine.getRenderHeight()));return{x:r.left+p.x*r.width/engine.getRenderWidth(),y:r.top+p.y*r.height/engine.getRenderHeight()}; },
  capture(size:number) { if (![64,128].includes(size)) throw new Error('Unsupported capture size'); const target=camera.target.clone(),height=camera.orthoTop!-camera.orthoBottom!; capturing=true;try{camera.target.set(game.position.x,1,game.position.z);stage.setViewHeight(3.5);engine.setSize(size,size);scene.render();return canvas.toDataURL('image/png');}finally{capturing=false;camera.target.copyFrom(target);engine.resize();stage.setViewHeight(height);} },
  cache: () => ({ ...families.stats(), contextLost, retired: retiredActors.length + retiredFamilies.length + retiredTemplates.length }),
  importBytes: (bytes: number[], expectedHash?: string) => load(new Uint8Array(bytes), undefined, undefined, expectedHash),
  dispose
} });
