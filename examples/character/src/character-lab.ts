import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { PointerEventTypes } from '@babylonjs/core/Events/pointerEvents.js';
import '@babylonjs/core/Culling/ray.js';
import { CHARACTER_LIMITS, createCharacterAuthoringPrompt, loadCharacterRecipe } from '@voxkera/engine-recipe';
import {compileCharacterAsset} from '@voxkera/voxel-core';
import { collectRigMeshes, createCharacterAssetRig, createVoxelStage } from '@voxkera/voxel-babylon';
import type { LabScene } from './types.js';
import { downloadText, readChatRecipe } from './chat-io.js';

/** Uses only public engine APIs; no RTS types, generators or animation drivers. */
export function createCharacterLab(scene: Scene, camera: ArcRotateCamera,
  onStats: (tri: number, vox: number, label: string) => void, content: HTMLElement): LabScene {
  content.innerHTML = `
    <h2>Character recipe v1</h2>
    <p>Runtime geometry · strict JSON · no model files</p>
    <details><summary>Create with a chat</summary>
      <p>Describe an asset, download its prompt and attach it to an ordinary chat. Paste or import the returned JSON below.</p>
      <label for="character-brief">Asset description / revision notes</label><textarea id="character-brief" rows="3" placeholder="A copper owl sentinel with hinged wings, glowing eyes and a scanning motion"></textarea>
      <button id="character-prompt">Download chat prompt</button>
      <p>After previewing, export feedback with errors or your visual revision notes for the next chat turn.</p>
      <button id="character-feedback">Export feedback for chat</button>
    </details>
    <label>Fixture</label><select id="character-fixture"><option value="warden">Humanoid warden</option><option value="lantern-beetle">Lantern beetle</option><option value="rune-sword">Equipment: rune sword</option><option value="copper-owl">Copper owl · authoring example</option></select>
    <label>Resolution</label><select id="character-resolution"><option value="540">540p nearest upscale</option><option value="0">Native (no postprocess)</option></select>
    <label>Recipe</label><textarea id="character-json" rows="8" style="width:100%"></textarea>
    <label for="character-import">Import recipe JSON</label><input id="character-import" type="file" accept=".json,application/json">
    <button id="character-build">Validate and build</button>
    <button id="character-export">Download validated recipe</button>
    <pre id="character-errors" style="white-space:pre-wrap;color:#f99"></pre>
    <p id="character-validation" role="status"></p>
    <label>Clip</label><select id="character-clip"></select>
    <label><input id="character-play" type="checkbox" checked> Play</label>
    <label>Time (seconds)</label><input id="character-time" type="range" min="0" max="1" step="0.01" value="0">
    <label>Review view</label><select id="character-view">
      <option value="three-quarter">Three-quarter</option><option value="front">Front (+Z)</option>
      <option value="side">Side (+X)</option><option value="back">Back (-Z)</option>
    </select><label>Part (or click model)</label><select id="character-part"></select>
    <label>Socket</label><select id="character-socket"></select>
    <label><input id="character-show-sockets" type="checkbox"> Show socket markers</label>
    <button id="character-equip">Attach rune sword to selected socket</button>
    <label>Explode inspection</label><input id="character-explode" type="range" min="0" max="1.5" step="0.05" value="0">
    <pre id="character-inspect" style="white-space:pre-wrap"></pre><p id="character-events"></p>
    <p id="character-contract"></p>`;
  const textarea = content.querySelector<HTMLTextAreaElement>('#character-json')!;
  const errors = content.querySelector<HTMLElement>('#character-errors')!;
  const brief = content.querySelector<HTMLTextAreaElement>('#character-brief')!;
  const validation = content.querySelector<HTMLElement>('#character-validation')!;
  const clips = content.querySelector<HTMLSelectElement>('#character-clip')!;
  const play = content.querySelector<HTMLInputElement>('#character-play')!;
  const time = content.querySelector<HTMLInputElement>('#character-time')!;
  const review = content.querySelector<HTMLSelectElement>('#character-view')!;
  const neutralReview = new URLSearchParams(location.search).get('review') === 'neutral-v1';
  const stage = createVoxelStage(scene, camera, { viewHeight: 1.8, pixelHeight: neutralReview ? 0 : 540, fillIntensity: .9 });
  // Face-forward neutral review lighting, not the darker environment default.
  stage.key.direction.set(-.6, -1, -.8); stage.key.position.set(6, 10, 8);
  stage.fill.diffuse.set(.9, .95, 1); stage.fill.groundColor.set(.25, .28, .3);
  if (neutralReview) {
    stage.key.diffuse.set(1, 1, 1); stage.key.intensity = .6;
    stage.fill.diffuse.set(1, 1, 1); stage.fill.groundColor.set(.8, .8, .8); stage.fill.intensity = 1;
    scene.clearColor = new Color4(.18, .20, .23, 1);
    document.body.dataset.reviewProfile = 'neutral-v1';
  }
  content.querySelector<HTMLSelectElement>('#character-resolution')!.onchange = event => stage.setPixelHeight(Number((event.target as HTMLSelectElement).value));
  let rig: ReturnType<typeof createCharacterAssetRig> | undefined;
  let equipment: ReturnType<typeof createCharacterAssetRig> | undefined;
  let asset: Extract<ReturnType<typeof compileCharacterAsset>, { ok: true }>['asset'] | undefined;
  let explodeCentres = new Map<string, number[]>();
  const partSelect = content.querySelector<HTMLSelectElement>('#character-part')!;
  const socketSelect = content.querySelector<HTMLSelectElement>('#character-socket')!;
  const showSockets = content.querySelector<HTMLInputElement>('#character-show-sockets')!;
  let socketMarkers: ReturnType<typeof MeshBuilder.CreateBox>[] = [];
  showSockets.onchange = () => { for (const marker of socketMarkers) marker.isVisible = showSockets.checked; };
  const explode = content.querySelector<HTMLInputElement>('#character-explode')!;
  const eventsLabel = content.querySelector<HTMLElement>('#character-events')!;
  let requestVersion = 0;
  // A pending fixture/file must never overwrite a newer edit or build.
  textarea.oninput = () => { ++requestVersion; validation.textContent = 'Edited · validate to update the preview'; };
  let durations = new Map<string, { duration: number; loop: boolean }>();
  let disposed = false, elapsed = 0, revision = 0;
  let reviewDiameter = 1.4;
  function fitView() {
    const engine = scene.getEngine();
    const aspect = engine.getRenderWidth(true) / Math.max(1, engine.getRenderHeight(true));
    stage.setViewHeight(Math.max(1.8, reviewDiameter * 1.2 / Math.min(1, aspect)));
  }
  const fitObserver = scene.getEngine().onResizeObservable.add(fitView);
  const abort = new AbortController();
  const previous = { alpha: camera.alpha, beta: camera.beta, radius: camera.radius, target: camera.target.clone() };
  camera.target = Vector3.Zero(); camera.radius = 5; camera.beta = 1.1;
  const setView = () => {
    camera.alpha = ({ front: Math.PI / 2, side: 0, back: -Math.PI / 2, 'three-quarter': Math.PI / 4 })[review.value]!;
    camera.beta = review.value === 'three-quarter' ? 1.1 : Math.PI / 2;
  };
  setView(); review.onchange = setView;
  function inspect() {
    const part = asset?.recipe.parts.find(part => part.id === partSelect.value);
    const socket = asset?.recipe.sockets.find(socket => socket.id === socketSelect.value);
    content.querySelector('#character-inspect')!.textContent = JSON.stringify({ part, socket }, null, 2);
  }
  function rebuild() {
    ++requestVersion;
    errors.textContent = '';
    const result = readChatRecipe(textarea.value);
    if (!result.ok) {
      errors.textContent = result.errors.map(issue => `${issue.path} [${issue.code}]: ${issue.message}`).join('\n');
      validation.textContent = 'Rejected · previous preview preserved'; return;
    }
    // Preserve the previous good preview on invalid input.
    equipment?.dispose(); equipment = undefined; delete document.body.dataset.equipmentReady; rig?.dispose();
    asset = result.asset;
    explodeCentres = new Map(asset.recipe.parts.map(part => {
      const source = findPart(asset!.character.root, part.id);
      return [part.id, source.voxels.length ? [0, 1, 2].map(axis => source.voxels.reduce((sum, v) => sum + [v.x, v.y, v.z][axis]!, 0) / source.voxels.length) : part.pivot];
    }));
    rig = createCharacterAssetRig(scene, result.asset);
    rig.root.computeWorldMatrix(true);
    const bounds = rig.root.getHierarchyBoundingVectors(true);
    reviewDiameter = bounds.max.subtract(bounds.min).length(); fitView();
    const meshes = collectRigMeshes(rig.root);
    for (const mesh of meshes) { stage.addMesh(mesh); mesh.isPickable = true; }
    // Every named socket is inspectable; no special Tower weapon/socket names.
    socketMarkers = [];
    for (const [id, socket] of rig.sockets) {
      const marker = MeshBuilder.CreateBox(`character-socket:${id}`, { size: .7 }, scene);
      marker.parent = socket;
      marker.isVisible = showSockets.checked; marker.isPickable = false; socketMarkers.push(marker);
      const markerMat = new StandardMaterial(`character-socket-material:${id}`, scene);
      markerMat.emissiveColor = new Color3(0.15, 0.8, 0.6); marker.material = markerMat;
      marker.onDisposeObservable.addOnce(() => markerMat.dispose());
    }
    clips.replaceChildren(new Option('Rest pose', ''), ...result.asset.recipe.clips.map(clip => new Option(clip.id, clip.id)));
    clips.value = result.asset.recipe.clips[0]?.id ?? '';
    if (clips.value) rig.play(clips.value);
    partSelect.replaceChildren(...asset.recipe.parts.map(part => new Option(part.id, part.id)));
    socketSelect.replaceChildren(...asset.recipe.sockets.map(socket => new Option(socket.id, socket.id)));
    explode.value = '0'; inspect();
    durations = new Map(result.asset.recipe.clips.map(clip => [clip.id, { duration: clip.duration, loop: clip.loop }]));
    elapsed = 0; time.value = '0';
    time.max = String(result.asset.recipe.clips.find(clip => clip.id === clips.value)?.duration ?? 1);
    content.querySelector('#character-contract')!.textContent = 'Review targets (not auto-approved): ' + result.asset.recipe.quality.criticalFeatures.join('; ');
    onStats(meshes.reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0), result.asset.metrics.voxels, `character v1 / ${meshes.length} parts`);
    document.body.dataset.characterReady = result.asset.recipe.id;
    document.body.dataset.characterRevision = String(++revision);
    validation.textContent = `Validated and compiled · ${result.asset.metrics.voxels} voxels · visual review pending`;
  }
  content.querySelector<HTMLButtonElement>('#character-build')!.onclick = rebuild;
  content.querySelector<HTMLButtonElement>('#character-prompt')!.onclick = () =>
    downloadText('voxkera-chat-prompt.md', createCharacterAuthoringPrompt(brief.value), 'text/markdown');
  content.querySelector<HTMLButtonElement>('#character-export')!.onclick = () => {
    const result = readChatRecipe(textarea.value);
    if (!result.ok) { rebuild(); return; }
    downloadText(`${result.asset.recipe.id}.json`, JSON.stringify(result.asset.recipe, null, 2) + '\n', 'application/json');
  };
  content.querySelector<HTMLButtonElement>('#character-feedback')!.onclick = () => {
    const result = readChatRecipe(textarea.value);
    const report = result.ok
      ? { ok: true, metrics: result.asset.metrics, visualApproval: 'pending human review' }
      : { ok: false, errors: result.errors };
    downloadText('voxkera-chat-feedback.md', `Revise the character below using the same Voxkera v1 contract. Return one complete JSON object. Preserve unaffected IDs.\n\nRevision notes:\n${brief.value}\n\nHost validation/compile result:\n${JSON.stringify(report, null, 2)}\n\nCurrent response:\n${textarea.value.length <= CHARACTER_LIMITS.jsonChars ? textarea.value : '(Omitted: response exceeds host text ceiling. Return a smaller asset.)'}\n`, 'text/markdown');
  };
  const fileInput = content.querySelector<HTMLInputElement>('#character-import')!;
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0]; fileInput.value = '';
    if (!file) return;
    const version = ++requestVersion;
    // UTF-8 uses at most four bytes per character; the loader enforces text size too.
    if (file.size > CHARACTER_LIMITS.jsonChars * 4) {
      errors.textContent = '/ [InputLimit]: Recipe file exceeds host byte ceiling';
      validation.textContent = 'Rejected · previous preview preserved'; return;
    }
    try {
      const text = await file.text();
      if (!disposed && version === requestVersion) { textarea.value = text; rebuild(); }
    } catch (error) { if (!disposed && version === requestVersion) errors.textContent = String(error); }
  };
  clips.onchange = () => {
    elapsed = 0; time.value = '0'; time.max = String(durations.get(clips.value)?.duration ?? 1);
    if (clips.value) rig?.play(clips.value, { fadeSeconds: .15 }); else rig?.stop();
  };
  partSelect.onchange = inspect; socketSelect.onchange = inspect;
  explode.oninput = () => { play.checked = false; };
  const pointerObserver = scene.onPointerObservable.add(event => {
    if (event.type !== PointerEventTypes.POINTERPICK) return;
    const mesh = event.pickInfo?.pickedMesh;
    const part = mesh?.parent?.name;
    if (asset?.recipe.parts.some(candidate => candidate.id === part)) { partSelect.value = part!; inspect(); }
  });
  time.oninput = () => { play.checked = false; elapsed = Number(time.value); };
  const observer = scene.onBeforeRenderObservable.add(() => {
    if (!rig) return;
    const dt = Math.min(scene.getEngine().getDeltaTime() / 1000, .1);
    if (play.checked && Number(explode.value) === 0 && clips.value) {
      elapsed += dt; const events = rig.advance(dt);
      if (events.length) eventsLabel.textContent = events.map(event => `${event.type}: ${event.id ?? event.clip}`).join('; ');
    } else if (clips.value) rig.sampleClip(clips.value, elapsed);
    // Explode offsets only visual part layout; pivots/sockets are not a physics simulation.
    const amount = Number(explode.value);
    for (const definition of asset?.recipe.parts ?? []) {
      const node = rig.parts.get(definition.id)!;
      const centre = explodeCentres.get(definition.id)!;
      for (const mesh of node.getChildMeshes(true)) mesh.position.set(
        -definition.pivot[0] + (centre[0]! - asset!.character.root.pivot[0]) * amount,
        -definition.pivot[1] + (centre[1]! - asset!.character.root.pivot[1]) * amount,
        -definition.pivot[2] + (centre[2]! - asset!.character.root.pivot[2]) * amount,
      );
    }
    const clip = durations.get(clips.value);
    if (play.checked && clip) time.value = String(clip.loop ? elapsed % clip.duration : Math.min(elapsed, clip.duration));
    if (neutralReview) {
      const bounds = rig.root.getHierarchyBoundingVectors(true);
      camera.target.copyFrom(bounds.min.add(bounds.max).scale(.5));
      reviewDiameter = bounds.max.subtract(bounds.min).length(); fitView();
    }
  });
  function loadFixture(id: string) {
  const version = ++requestVersion;
  void fetch(`/characters/${id}.json`, { signal: abort.signal }).then(response => {
    if (!response.ok) throw new Error(`Character fixture HTTP ${response.status}`);
    return response.text();
  }).then(json => { if (!disposed && version === requestVersion) { textarea.value = json; rebuild(); } })
    .catch(error => { if (!disposed && version === requestVersion) errors.textContent = String(error); });
  }
  content.querySelector<HTMLSelectElement>('#character-fixture')!.onchange = event => loadFixture((event.target as HTMLSelectElement).value);
  content.querySelector<HTMLButtonElement>('#character-equip')!.onclick = async () => {
    const owner = rig, socket = socketSelect.value;
    if (!owner || !socket) return;
    try {
      const response = await fetch('/characters/rune-sword.json', { signal: abort.signal });
      const parsed = loadCharacterRecipe(await response.text());
      const compiled = parsed.ok ? compileCharacterAsset(parsed.recipe) : parsed;
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
      if (disposed || rig !== owner) return;
      equipment?.dispose(); equipment = createCharacterAssetRig(scene, compiled.asset);
      owner.attach(socket, equipment.root, 10, equipment.sockets.get('grip'));
      for (const mesh of collectRigMeshes(equipment.root)) stage.addMesh(mesh);
      document.body.dataset.equipmentReady = compiled.asset.recipe.id;
    } catch (error) { if (!disposed) errors.textContent = String(error); }
  };
  loadFixture('warden');
  return { dispose() {
    if (disposed) return;
    disposed = true; abort.abort(); scene.onBeforeRenderObservable.remove(observer); scene.onPointerObservable.remove(pointerObserver);
    scene.getEngine().onResizeObservable.remove(fitObserver);
    equipment?.dispose(); rig?.dispose(); stage.dispose(); delete document.body.dataset.characterReady; delete document.body.dataset.equipmentReady;
    delete document.body.dataset.characterRevision; delete document.body.dataset.reviewProfile;
    camera.alpha = previous.alpha; camera.beta = previous.beta; camera.radius = previous.radius; camera.target = previous.target;
  } };
}

function findPart(part: import('@voxkera/voxel-core').PartNode, id: string): import('@voxkera/voxel-core').PartNode {
  if (part.name === id) return part;
  for (const child of part.children) { const found = findPartOrNull(child, id); if (found) return found; }
  throw new Error(`Missing part ${id}`);
}
function findPartOrNull(part: import('@voxkera/voxel-core').PartNode, id: string): import('@voxkera/voxel-core').PartNode | null {
  if (part.name === id) return part;
  for (const child of part.children) { const found = findPartOrNull(child, id); if (found) return found; }
  return null;
}
