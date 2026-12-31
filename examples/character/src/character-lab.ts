import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { regionReview } from './region-review.js';
import { intersects } from './screen-bounds.js';
import '@babylonjs/core/Culling/ray.js';
import { CHARACTER_LIMITS, createCharacterAuthoringPrompt, loadCharacterRecipe } from '@voxkera/engine-recipe';
import {compileCharacterAsset} from '@voxkera/voxel-core';
import { collectRigMeshes, createCharacterAssetRig, createRuntimeModelPipeline, createVoxelStage,
  type CharacterInstance, type RuntimeModelPipeline } from '@voxkera/voxel-babylon';
import type { LabScene } from './types.js';
import { downloadText, readChatRecipe } from './chat-io.js';
import { createGeometryPanel } from './geometry-panel.js';
import { RecipeStore, type EditResult, type RecipeSnapshot } from './recipe-store.js';
import { createCharacterInspector } from './character-inspector.js';
import { createAnimationInspector } from './animation-inspector.js';
import { createReferenceReview } from './reference-review.js';
import { pointerRange, showIssues } from './source-navigation.js';
import { createSourceComparison } from './source-comparison.js';
import {ReviewProject,PROJECT_LIMITS,type ProjectPresentation} from './review-project.js';
import {createReviewProjectPanel} from './review-project-panel.js';
import {decodeBytes,imageFromBytes} from './project-images.js';
import { createStudioWorkspace } from './studio-workspace.js';
import { createStructureInspector } from './structure-inspector.js';
import type { SelectionRemap } from './structure-edits.js';
import { createTopologyInspector } from './topology-inspector.js';
import { modelFingerprint, modelGeometryStats } from './model-geometry-stats.js';

interface ImportTrace {
  bytes: number;
  startedAt: number;
  fileReadAt?: number;
  compiledAt?: number;
  mountedAt?: number;
  acceptedAt?: number;
  readyRenderAt?: number;
}

/** Uses only public engine APIs; no RTS types, generators or animation drivers. */
export function createCharacterLab(scene: Scene, camera: ArcRotateCamera,
  onStats: (tri: number, vox: number, label: string) => void, content: HTMLElement): LabScene {
  content.innerHTML = `
    <div id="workspace-library"><span class="eyebrow">Asset library</span><h2>Your workspace</h2>
    <label for="character-fixture">Example</label><select id="character-fixture"><option value="" disabled>Choose an example...</option><option value="warden">Humanoid warden</option><option value="lantern-beetle">Lantern beetle</option><option value="rune-sword">Rune sword</option><option value="copper-owl">Copper owl</option><option value="black-gold-knight">Black / gold knight</option></select>
    <label for="character-part" class="outline-heading">Parts <span id="workspace-part-count"></span></label><select id="character-part" size="12" aria-label="Character parts"></select></div>
    <section id="source-chat-pane">
      <p>Describe an asset, download its prompt and attach it to an ordinary chat. Paste or import the returned JSON below.</p>
      <label for="character-brief">Asset description / revision notes</label><textarea id="character-brief" rows="3" placeholder="A copper owl sentinel with hinged wings, glowing eyes and a scanning motion"></textarea>
      <button id="character-prompt">Download chat prompt</button>
      <p>After previewing, export feedback with errors or your visual revision notes for the next chat turn.</p>
      <button id="character-feedback">Export feedback for chat</button>
    </section><section id="source-json-pane"><label for="character-json">Recipe JSON</label><textarea id="character-json" rows="14" spellcheck="false"></textarea>
    <button id="character-build">Validate and build</button>
    <pre id="character-errors" style="white-space:pre-wrap;color:#f99"></pre>
    </section><label id="recipe-import-action" class="file-action" for="character-import">Import JSON<input id="character-import" type="file" accept=".json,application/json"></label>
    <button id="character-export" class="primary-action">Export JSON <span aria-hidden="true">↗</span></button>
    <p id="character-validation" role="status"></p><div id="transport-controls">
    <label class="transport-play"><input id="character-play" type="checkbox"> Play</label>
    <label class="transport-clip" for="character-clip">Animation<select id="character-clip"></select></label>
    <label class="transport-time" for="character-time">Time (seconds)<input id="character-time" type="range" min="0" max="1" step="any" value="0"></label><output id="character-time-readout">0.00 s</output>
    <p id="character-events" aria-live="polite"></p></div>
    <div id="view-controls"><button id="workspace-library-toggle" aria-label="Show asset library" aria-expanded="false">Assets</button><label for="character-view" class="sr-only">View</label><select id="character-view" aria-label="View">
      <option value="three-quarter">Three-quarter</option><option value="front">Front (+Z)</option>
      <option value="side">Side (+X)</option><option value="back">Back (-Z)</option><option value="custom">Custom camera</option>
    </select><button id="character-frame" title="Frame model (F)">Frame <kbd>F</kbd></button><button id="character-reset" title="Rest pose and clear preview attachments">Reset preview</button>
    <details id="viewport-options"><summary aria-label="View settings" title="View settings">⋯</summary><div class="view-settings"><label for="character-resolution">Preview resolution</label><select id="character-resolution" aria-label="Resolution"><option value="0">Native</option><option value="540">540p</option></select></div></details></div>
    <div id="reference-review"></div><div id="socket-tools"><label for="character-socket">Attachment point</label><select id="character-socket"></select>
    <label><input id="character-show-sockets" type="checkbox"> Show socket markers</label>
    <p id="attachment-note" class="field-help"></p><label id="attachment-test-label"><input id="attachment-test" type="checkbox"> Allow an unusual mount for a placement test</label>
    <button id="character-equip">Preview rune sword</button><button id="character-unequip" disabled>Remove attachment</button></div>
    <div id="explode-tools"><label for="character-explode">Exploded view</label><input id="character-explode" type="range" min="0" max="1.5" step="0.05" value="0"></div>
    <section id="source-inspect-pane"><pre id="character-inspect"></pre><p id="character-contract"></p></section>`;
  const textarea = document.querySelector<HTMLTextAreaElement>('#character-json')!;
  const errors = document.querySelector<HTMLElement>('#character-errors')!;
  const brief = document.querySelector<HTMLTextAreaElement>('#character-brief')!;
  const validation = document.querySelector<HTMLElement>('#character-validation')!;
  const clips = document.querySelector<HTMLSelectElement>('#character-clip')!;
  const play = document.querySelector<HTMLInputElement>('#character-play')!;
  const time = document.querySelector<HTMLInputElement>('#character-time')!;
  const review = document.querySelector<HTMLSelectElement>('#character-view')!;
  const query = new URLSearchParams(location.search);
  const neutralReview = query.get('review') === 'neutral-v1';
  const measureImports = query.get('model-benchmark') === 'import';
  let importTrace: ImportTrace | undefined;
  const importRenderObserver = measureImports ? scene.onAfterRenderObservable.add(() => {
    if (importTrace?.acceptedAt !== undefined && importTrace.readyRenderAt === undefined && scene.isReady()) {
      importTrace.readyRenderAt = performance.now();
    }
  }) : undefined;
  const stage = createVoxelStage(scene, camera, { viewHeight: 1.8, pixelHeight: 0, fillIntensity: .9 });
  scene.clearColor = new Color4(28/255, 28/255, 28/255, 1);
  // Face-forward neutral review lighting, not the darker environment default.
  stage.key.direction.set(-.6, -1, -.8); stage.key.position.set(6, 10, 8);
  stage.fill.diffuse.set(.9, .95, 1); stage.fill.groundColor.set(.25, .28, .3);
  if (neutralReview) {
    stage.key.diffuse.set(1, 1, 1); stage.key.intensity = .6;
    stage.fill.diffuse.set(1, 1, 1); stage.fill.groundColor.set(.8, .8, .8); stage.fill.intensity = 1;
    scene.clearColor = new Color4(.18, .20, .23, 1);
    document.body.dataset.reviewProfile = 'neutral-v1';
    document.querySelector<HTMLSelectElement>('#character-resolution')!.value = '0';
  }
  document.querySelector<HTMLSelectElement>('#character-resolution')!.onchange = event => {
    stage.setPixelHeight(Number((event.target as HTMLSelectElement).value));
    document.querySelector<HTMLDetailsElement>('#viewport-options')!.open = false;
  };
  let rig: ReturnType<typeof createCharacterAssetRig> | undefined;
  let equipment: ReturnType<typeof createCharacterAssetRig> | undefined;
  let equippedSocketId: string | undefined;
  let asset: Extract<ReturnType<typeof compileCharacterAsset>, { ok: true }>['asset'] | undefined;
  let explodeCentres = new Map<string, number[]>();
  const partSelect = document.querySelector<HTMLSelectElement>('#character-part')!;
  const socketSelect = document.querySelector<HTMLSelectElement>('#character-socket')!;
  const showSockets = document.querySelector<HTMLInputElement>('#character-show-sockets')!;
  let socketMarkers: ReturnType<typeof MeshBuilder.CreateBox>[] = [];
  showSockets.onchange = () => { for (const marker of socketMarkers) marker.isVisible = showSockets.checked; };
  const explode = document.querySelector<HTMLInputElement>('#character-explode')!;
  const eventsLabel = document.querySelector<HTMLElement>('#character-events')!;
  let requestVersion = 0;
  let runtime: RuntimeModelPipeline | undefined, previewAbort: AbortController | undefined;
  function nextRequest() {
    previewAbort?.abort();
    previewAbort = undefined;
    return ++requestVersion;
  }
  // A pending fixture/file must never overwrite a newer edit or build.
  let store: RecipeStore | undefined, builtText = '', dirty = true, busy = false, lastEditMs = 0;
  let project:ReviewProject|undefined;
  let workspace:ReturnType<typeof createStudioWorkspace>|undefined;
  let equipmentRequest = 0, attachmentLoading = false;
  const inspector = createCharacterInspector(document.querySelector<HTMLElement>('#editor-inspector')!, {
    store: () => store, edit: applyEdit, history: changeHistory, navigate,
  });
  const geometryHost=document.createElement('div'); geometryHost.id='geometry-panel';
  document.querySelector('#editor-errors')!.after(geometryHost);
  const geometry=createGeometryPanel(geometryHost,{apply:applyGeometry,open:openGeometry});
  const structure = createStructureInspector({ store: () => store, edit: applyEdit,
    selectPart: id => { partSelect.value = id; inspect(); },
    selectSocket: id => { socketSelect.value = id; inspect(); },
    openShape: () => workspace?.open('model', 'model-shape'),
  });
  const topology = createTopologyInspector({ store: () => store, edit: applyEdit, select: id => { partSelect.value = id; inspect(); } });
  const reference = createReferenceReview(document.querySelector<HTMLElement>('#reference-review')!, document.querySelector<HTMLElement>('.preview-surface')!,image=>{if(!project)return;try{project.setIntake({...project.snapshot.intake,reference:image});projectPanel.clearError();}catch(error){projectPanel.error(error);throw error;}inspect();});
  const comparisonHost = document.createElement('div'); comparisonHost.id = 'source-comparison';
  document.querySelector('#editor-errors')!.after(comparisonHost);
  const comparison = createSourceComparison(comparisonHost, path => navigate(path, false));
  const animationHost = document.createElement('div'); animationHost.id = 'animation-inspector';
  comparisonHost.after(animationHost);
  const animation = createAnimationInspector(animationHost, {
    store: () => store,
    edit: commands => { play.checked = false; elapsed = Number(time.value); return applyEdit(commands); },
    selectClip: id => { if (clips.value !== id) { clips.value = id; changeClip(); } else inspect(); },
    seek: seconds => { play.checked = false; elapsed = seconds; time.value = String(seconds); },
  });
  const projectHost=document.createElement('div');projectHost.id='review-project';comparisonHost.after(projectHost);
  const projectPanel=createReviewProjectPanel(projectHost,{current:()=>project,run:job=>{void runProject(job);},open:file=>{void openProject(file);},save:includeReference=>{void runProject(p=>{p.setPresentation(presentation());downloadText(`${asset!.recipe.id}.review-project.json`,p.exportText(includeReference),'application/json');});},capture:()=>{void runProject(async p=>{const hash=store!.snapshot.hash;play.checked=false;const clip=durations.get(clips.value);if(clip)elapsed=clip.loop?elapsed%clip.duration:Math.min(elapsed,clip.duration);time.value=String(elapsed);if(clip)elapsed=Number(time.value);for(let i=0;i<120;i++){await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));if(i>1&&scene.isReady())break;if(i===119)throw new Error('Viewport readiness timeout');}if(project!==p||dirty||store?.snapshot.hash!==hash)throw new Error('Source changed during viewport capture');if(scene.getActiveMeshes().length===0)throw new Error('No model visible in current viewport');const view=presentation(),canvas=document.querySelector<HTMLCanvasElement>('#canvas')!;const image=await imageFromBytes(decodeBytes(canvas.toDataURL('image/png').split(',')[1],1000000),'image/png','viewport.png',1000000);await p.addEvidence(image,view,hash);});},navigate});
  function navigate(path: string, openSource = true) {
    if (openSource) workspace?.open('source', 'source-json');
    const match = /^\/parts\/(\d+)(?:\/|$)/.exec(path);
    if (match && asset?.recipe.parts[Number(match[1])]) { partSelect.value = asset.recipe.parts[Number(match[1])]!.id; inspect(); }
    const range = pointerRange(textarea.value, path);
    if (range && openSource) { textarea.focus(); textarea.setSelectionRange(...range); textarea.scrollTop = textarea.value.slice(0, range[0]).split('\n').length * 17 - textarea.clientHeight / 2; }
  }
  textarea.oninput = () => { nextRequest(); store?.cancelPending(); busy = false; dirty = true; inspect(); validation.textContent = 'Edited · validate to update the preview'; };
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
    if(review.value==='custom')return;
    camera.alpha = ({ front: Math.PI / 2, side: 0, back: -Math.PI / 2, 'three-quarter': Math.PI / 4 })[review.value]!;
    camera.beta = review.value === 'three-quarter' ? 1.1 : Math.PI / 2;
  };
  setView(); review.onchange = setView;
  function inspect() {
    const part = asset?.recipe.parts.find(part => part.id === partSelect.value);
    const socket = asset?.recipe.sockets.find(socket => socket.id === socketSelect.value);
    document.querySelector('#character-inspect')!.textContent = JSON.stringify({ part, socket }, null, 2);
    inspector.refresh(store, partSelect.value, socketSelect.value, dirty, busy);
    geometry.refresh(store, partSelect.value, dirty || busy);
    structure.refresh(store, partSelect.value, socketSelect.value, dirty || busy);
    topology.refresh(store, partSelect.value, dirty || busy);
    animation.refresh(store, clips.value, partSelect.value, dirty || busy);
    comparison.refresh(store?.snapshot, dirty || busy);
    projectPanel.refresh(project,dirty||busy,dirty);reference.setDisabled(busy);
    updateAttachment();
  }
  async function rebuild(newProject=false, trace?: ImportTrace, original=textarea.value): Promise<boolean> {
    const version = nextRequest();
    store?.cancelPending(); dirty = true; busy = true; inspect();
    errors.textContent = '';
    const result = readChatRecipe(textarea.value);
    if (trace) trace.compiledAt = performance.now();
    if (!result.ok) {
      showIssues(errors, result.errors, navigate);
      validation.textContent = 'Rejected · previous preview preserved'; dirty = true; busy = false; inspect(); return false;
    }
    let preparedRig: CharacterInstance | undefined;
    let directPreview = false;
    try {
      const changed=!store||JSON.stringify(store.snapshot.recipe)!==JSON.stringify(result.asset.recipe);
      if(changed&&!newProject)project?.assertCanChange();reference.cancelPending();
      const next = !newProject && store && JSON.stringify(store.snapshot.recipe) === JSON.stringify(result.asset.recipe)
        ? store : await RecipeStore.fromCompiled(result.asset, original.trimStart().startsWith('{') ? original : undefined);
      if (disposed || version !== requestVersion) return false;
      const nextProject=newProject||!project?ReviewProject.create(next.snapshot):project;
      if (!measureImports && typeof Worker === 'function' &&
        (result.asset.metrics.voxels > 2_048 || result.asset.metrics.meshingCells > 8_192)) {
        runtime ??= createRuntimeModelPipeline(scene);
        const controller = new AbortController();
        previewAbort = controller;
        const source = new TextEncoder().encode(JSON.stringify(result.asset.recipe));
        try {
          const { template } = await runtime.create(source, { signal: controller.signal });
          try {
            if (disposed || version !== requestVersion) return false;
            preparedRig = template.instantiate();
          } finally { template.dispose(); }
        } catch (error) {
          if (disposed || version !== requestVersion) return false;
          // Already validated. Only a too-large worker packet can fall back
          // to the same direct Studio path used by inspector transactions.
          if (!(error instanceof Error && error.name === 'RuntimeModelQuotaError' &&
                error.message.startsWith('Prepared model exceeds '))) throw error;
          directPreview = true;
        }
      }
      mountAsset(result.asset, false, undefined, preparedRig);
      if (directPreview) validation.textContent = 'Direct preview · prepared model exceeds worker quota';
      preparedRig = undefined;
      if (trace) trace.mountedAt = performance.now();
      if(nextProject===project)nextProject.syncSource(next.snapshot,'source','Validated source JSON draft');else{reference.reset();projectPanel.clearError();}
      if (next !== store) comparison.reset(next.snapshot);
      store = next;project=nextProject; builtText = textarea.value; dirty = false; busy = false;inspect();
      if (trace) trace.acceptedAt = performance.now();
      return true;
    } catch (error) {
      if (!disposed && version === requestVersion) {
        busy = false;
        if (!globalThis.crypto?.subtle) {
          store = undefined; dirty = true; mountAsset(result.asset, false);
          validation.textContent = 'Preview ready · use localhost or HTTPS to enable source editing'; return true;
        }
        errors.textContent = String(error); validation.textContent = 'Preview failed · source draft retained'; inspect();
      }
      return false;
    } finally { preparedRig?.dispose(); }
  }
  function mountAsset(nextAsset: NonNullable<typeof asset>, preserve: boolean, selection?: SelectionRemap, preview?: CharacterInstance) {
    selectionReview.reset();
    inspector.error('');
    equipmentRequest++; attachmentLoading = false;
    const selected = { part: partSelect.value, socket: socketSelect.value, clip: clips.value, elapsed: Number(time.value), equipped: equippedSocketId };
    if (selection) {
      const remap = (id: string, pairs: SelectionRemap['parts']) => pairs.find(([from]) => from === id)?.[1] ?? id;
      selected.part = remap(selected.part, selection.parts); selected.socket = remap(selected.socket, selection.sockets);
      if (selected.equipped) selected.equipped = remap(selected.equipped, selection.sockets);
      animation.remapParts(selection.parts);
    }
    const nextRig = preview ?? createCharacterAssetRig(scene, nextAsset);
    equipment?.dispose(); equipment = undefined; delete document.body.dataset.equipmentReady; rig?.dispose();
    equippedSocketId = undefined;
    asset = nextAsset;
    explodeCentres = new Map(asset.recipe.parts.map(part => {
      const source = findPart(asset!.character.root, part.id);
      return [part.id, source.voxels.length ? [0, 1, 2].map(axis => source.voxels.reduce((sum, v) => sum + [v.x, v.y, v.z][axis]!, 0) / source.voxels.length) : part.pivot];
    }));
    rig = nextRig;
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
    clips.replaceChildren(new Option('Rest pose', ''), ...asset.recipe.clips.map(clip => new Option(clip.id, clip.id)));
    clips.value = preserve ? (asset.recipe.clips.some(c => c.id === selected.clip) ? selected.clip : '') : '';
    if (!preserve) { play.checked = false; document.querySelector<HTMLInputElement>('#attachment-test')!.checked = false; }
    if (clips.value) rig.play(clips.value);
    partSelect.replaceChildren(...asset.recipe.parts.map(part => {
      let depth = 0, parent = part.parent;
      while (parent) { depth++; parent = asset!.recipe.parts.find(p => p.id === parent)?.parent; }
      return new Option(`${'  '.repeat(depth)}${depth ? '↳ ' : '◇ '}${part.id}`, part.id);
    }));
    document.querySelector('#workspace-part-count')!.textContent = String(asset.recipe.parts.length);
    document.querySelector('#workspace-name')!.textContent = asset.recipe.id;
    socketSelect.replaceChildren(...asset.recipe.sockets.map(socket => new Option(socket.id, socket.id)));
    partSelect.value = preserve && asset.recipe.parts.some(p => p.id === selected.part) ? selected.part : asset.recipe.parts.find(p => !p.parent)!.id;
    if (preserve && asset.recipe.sockets.some(s => s.id === selected.socket)) socketSelect.value = selected.socket;
    explode.value = '0'; inspect();
    durations = new Map(asset.recipe.clips.map(clip => [clip.id, { duration: clip.duration, loop: clip.loop }]));
    const duration = durations.get(clips.value)?.duration;
    elapsed = preserve && duration !== undefined ? Math.max(0, Math.min(selected.elapsed, duration)) : 0;
    time.max = String(duration ?? 1); time.value = String(elapsed);
    if (clips.value) rig.sampleClip(clips.value, elapsed);
    document.querySelector('#character-contract')!.textContent = 'Review targets (not auto-approved): ' + asset.recipe.quality.criticalFeatures.join('; ');
    const fixtureSelect = document.querySelector<HTMLSelectElement>('#character-fixture')!;
    fixtureSelect.value = [...fixtureSelect.options].some(option => option.value === asset!.recipe.id) ? asset.recipe.id : '';
    onStats(meshes.reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0), asset.metrics.voxels, `character v1 / ${asset.recipe.id} / ${meshes.length} parts`);
    document.body.dataset.characterReady = asset.recipe.id;
    document.body.dataset.characterRevision = String(++revision);
    validation.textContent = `Validated and compiled · ${asset.metrics.voxels} voxels · visual review pending`;
    if (preserve && selected.equipped && asset.recipe.sockets.some(s => s.id === selected.equipped)) void equip(selected.equipped);
  }
  function acceptEdit(result: EditResult,event:'source'|'agent'|'undo'|'redo'='source',summary='Manual source edit') {
    inspector.showResult(result);
    if (!result.ok) return;
    project?.syncSource(result.snapshot,event,summary,result.selection);
    textarea.value = result.snapshot.text; builtText = textarea.value; dirty = false;
    mountAsset(result.asset, true, result.selection);
  }
  async function applyEdit(commands: unknown, baseHash?: string) {
    if (!store || dirty || busy || textarea.value !== builtText) { inspector.error('/ [DraftPending]: Validate the JSON draft before editing'); return; }
    try{project?.assertCanChange(baseHash!==undefined);}catch(error){projectPanel.error(error);return;}reference.cancelPending();
    const owner = store, priorHash=store.snapshot.hash, version = ++requestVersion, start = performance.now(); busy = true; inspect();
    const result = await owner.apply(commands, baseHash ?? owner.snapshot.hash);
    if (disposed || version !== requestVersion || owner !== store) return;
    if(baseHash!==undefined&&baseHash===priorHash&&(!result.ok||result.snapshot.hash===priorHash))project?.recordAgentAttempt('Agent attempt without source change: '+JSON.stringify(result.ok?commands:result.errors.map(issue=>({code:issue.code,path:issue.path}))));
    busy = false; acceptEdit(result,baseHash!==undefined?'agent':'source',(baseHash!==undefined?'Agent commands: ':'Inspector commands: ')+JSON.stringify(commands)); lastEditMs = performance.now() - start; inspect();
  }
  async function applyGeometry(edit:string,expected:RecipeSnapshot) {
    if (!store || dirty || busy || store.snapshot !== expected || textarea.value !== builtText) return;
    try {project?.assertCanChange();} catch(error) {projectPanel.error(error);return;}
    const owner=store,version=nextRequest();
    reference.cancelPending();busy=true;inspect();
    try {
      const result=await owner.applyGeometry(edit,expected);
      if(!disposed && version===requestVersion && owner===store)acceptEdit(result,'source','Applied geometry edit');
    } catch(error) { if(!disposed && version===requestVersion)inspector.error(String(error)); }
    finally { if(!disposed && version===requestVersion){busy=false;inspect();} }
  }
  async function openGeometry(file:File) {
    if(dirty||busy)return;
    const version=nextRequest();
    store?.cancelPending();reference.cancelPending();busy=true;inspect();
    try {
      if(file.size>8_000_000)throw new Error('Geometry file exceeds the byte limit');
      const loaded=await RecipeStore.openGeometry(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));
      if(disposed||version!==requestVersion)return;
      if(!loaded.ok){inspector.showResult(loaded);return;}
      const nextProject=ReviewProject.create(loaded.store.snapshot);
      mountAsset(loaded.asset,false);
      store=loaded.store;project=nextProject;reference.reset();projectPanel.clearError();
      textarea.value=store.snapshot.text;builtText=textarea.value;
      comparison.reset(store.snapshot);
    } catch(error) { if(!disposed && version===requestVersion)inspector.error(String(error)); }
    finally { if(!disposed && version===requestVersion){busy=false;inspect();} }
  }
  function changeHistory(direction: 'undo' | 'redo') {
    if (!store || dirty || busy) return;
    try{project?.assertCanChange();}catch(error){projectPanel.error(error);return;}reference.cancelPending();
    ++requestVersion; acceptEdit(direction === 'undo' ? store.undo() : store.redo(),direction,'Source history '+direction); inspect();
  }
  document.querySelector<HTMLButtonElement>('#character-build')!.onclick = ()=>{void rebuild();};
  document.querySelector<HTMLButtonElement>('#character-prompt')!.onclick = () =>
    downloadText('voxkera-chat-prompt.md', createCharacterAuthoringPrompt(brief.value), 'text/markdown');
  document.querySelector<HTMLButtonElement>('#character-export')!.onclick = async () => {
    const result = readChatRecipe(textarea.value);
    if (!result.ok) { await rebuild(); return; }
    if (dirty && !await rebuild()) return;
    downloadText(`${result.asset.recipe.id}.json`, store?.snapshot.text ?? JSON.stringify(result.asset.recipe, null, 2) + '\n', 'application/json');
  };
  document.querySelector<HTMLButtonElement>('#character-feedback')!.onclick = () => {
    const result = readChatRecipe(textarea.value);
    const report = result.ok
      ? { ok: true, metrics: result.asset.metrics, visualApproval: 'pending human review' }
      : { ok: false, errors: result.errors };
    downloadText('voxkera-chat-feedback.md', `Revise the character below using the same Voxkera v1 contract. Return one complete JSON object. Preserve unaffected IDs.\n\nRevision notes:\n${brief.value}\n\nHost validation/compile result:\n${JSON.stringify(report, null, 2)}\n\nCurrent response:\n${textarea.value.length <= CHARACTER_LIMITS.jsonChars ? textarea.value : '(Omitted: response exceeds host text ceiling. Return a smaller asset.)'}\n`, 'text/markdown');
  };
  const fileInput = document.querySelector<HTMLInputElement>('#character-import')!;
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0]; fileInput.value = '';
    if (!file) return;
    const trace: ImportTrace | undefined = measureImports ? { bytes: file.size, startedAt: performance.now() } : undefined;
    importTrace = trace;
    const version = nextRequest();
    store?.cancelPending(); busy = false; dirty = true; inspect();
    // UTF-8 uses at most four bytes per character; the loader enforces text size too.
    if (file.size > CHARACTER_LIMITS.jsonChars * 4) {
      errors.textContent = '/ [InputLimit]: Recipe file exceeds host byte ceiling';
      validation.textContent = 'Rejected · previous preview preserved'; return;
    }
    try {
      const text = await file.text();
      if (trace) trace.fileReadAt = performance.now();
      if (!disposed && version === requestVersion) { textarea.value = text; textarea.setSelectionRange(0, 0); textarea.scrollTop = 0; rebuild(true, trace, text); }
    } catch (error) { if (!disposed && version === requestVersion) errors.textContent = String(error); }
  };
  function changeClip() {
    elapsed = 0; time.value = '0'; time.max = String(durations.get(clips.value)?.duration ?? 1);
    if (clips.value) rig?.play(clips.value, { fadeSeconds: .15 }); else rig?.stop();
    inspect();
  }
  clips.onchange = changeClip;
  function closeLibrary() { document.body.dataset.libraryOpen = 'false'; document.querySelector('#workspace-library-toggle')!.setAttribute('aria-expanded', 'false'); }
  partSelect.onchange = () => { inspect(); closeLibrary(); };
  socketSelect.onchange = () => { equipmentRequest++; attachmentLoading = false; document.querySelector<HTMLInputElement>('#attachment-test')!.checked = false; inspect(); };
  explode.oninput = () => { play.checked = false; };
  const selectionReview = regionReview(document.querySelector<HTMLCanvasElement>('#canvas')!, {
    click(x, y) {
      const part = scene.pick(x, y)?.pickedMesh?.parent?.name;
      if (asset?.recipe.parts.some(candidate => candidate.id === part)) { partSelect.value = part!; inspect(); }
    },
    describe(rect) {
      if (!asset || !rig) return;
      play.checked = false;
      const parts = new Set(collectRigMeshes(rig.root)
        .filter(mesh => mesh.isVisible && mesh.isEnabled() && intersects(scene, rect, mesh.getBoundingInfo().boundingBox.vectorsWorld))
        .map(mesh => mesh.parent?.name));
      const ids = asset.recipe.parts.filter(part => parts.has(part.id)).map(part => part.id);
      return {
        label: [asset.recipe.id, ...ids].join(' · '),
        context: { character: asset.recipe.id, sourceHash: store?.snapshot.hash, parts: ids, clip: clips.value,
          time: Number(time.value), camera: camera.position.asArray() },
      };
    },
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
    layoutParts(Number(explode.value));
    const clip = durations.get(clips.value);
    if (play.checked && clip) time.value = String(clip.loop ? elapsed % clip.duration : Math.min(elapsed, clip.duration));
    document.querySelector('#character-time-readout')!.textContent = `${Number(time.value).toFixed(2)} s`;
    document.querySelector('#viewport-pose')!.textContent = clips.value ? `${clips.value} / ${Number(time.value).toFixed(2)} s` : 'Rest pose';
    if (neutralReview) {
      const bounds = rig.root.getHierarchyBoundingVectors(true, mesh => mesh.isVisible && mesh.isEnabled());
      camera.target.copyFrom(bounds.min.add(bounds.max).scale(.5));
      reviewDiameter = bounds.max.subtract(bounds.min).length(); fitView();
    }
  });
  function layoutParts(amount: number) {
    if (!rig) return;
    for (const definition of asset?.recipe.parts ?? []) {
      const node = rig.parts.get(definition.id)!;
      const centre = explodeCentres.get(definition.id)!;
      for (const mesh of node.getChildMeshes(true)) mesh.position.set(
        -definition.pivot[0] + (centre[0]! - asset!.character.root.pivot[0]) * amount,
        -definition.pivot[1] + (centre[1]! - asset!.character.root.pivot[1]) * amount,
        -definition.pivot[2] + (centre[2]! - asset!.character.root.pivot[2]) * amount,
      );
    }
  }
  function loadFixture(id: string) {
  const version = nextRequest();
  store?.cancelPending(); busy = false; dirty = true; inspect();
  void fetch(`/characters/${id}.json`, { signal: abort.signal }).then(response => {
    if (!response.ok) throw new Error(`Character fixture HTTP ${response.status}`);
    return response.text();
  }).then(json => { if (!disposed && version === requestVersion) { textarea.value = json; rebuild(true, undefined, json); } })
    .catch(error => { if (!disposed && version === requestVersion) errors.textContent = String(error); });
  }
  document.querySelector<HTMLSelectElement>('#character-fixture')!.onchange = event => { loadFixture((event.target as HTMLSelectElement).value); closeLibrary(); };
  async function equip(socketOverride?: string) {
    const owner = rig, socket = socketOverride ?? socketSelect.value;
    if (!owner || !socket) return;
    if (!socketOverride && !handMount() && !document.querySelector<HTMLInputElement>('#attachment-test')!.checked) return;
    const version = ++equipmentRequest; attachmentLoading = true; updateAttachment();
    try {
      const response = await fetch('/characters/rune-sword.json', { signal: abort.signal });
      const parsed = loadCharacterRecipe(await response.text());
      const compiled = parsed.ok ? compileCharacterAsset(parsed.recipe) : parsed;
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
      if (disposed || rig !== owner || version !== equipmentRequest) return;
      equipment?.dispose(); equipment = createCharacterAssetRig(scene, compiled.asset);
      owner.attach(socket, equipment.root, 10, equipment.sockets.get('grip'));
      equippedSocketId = socket;
      for (const mesh of collectRigMeshes(equipment.root)) stage.addMesh(mesh);
      document.body.dataset.equipmentReady = compiled.asset.recipe.id;
    } catch (error) { if (!disposed && version === equipmentRequest) inspector.error(`Attachment failed: ${String(error)}`); }
    finally { if (!disposed && version === equipmentRequest) { attachmentLoading = false; updateAttachment(); } }
  }
  // Curated example hints live in the UI; v1 itself declares no equipment roles.
  function handMount() {
    const socket = asset?.recipe.sockets.find(s => s.id === socketSelect.value);
    return asset?.recipe.id === 'warden' && ((socket?.id === 'weapon' && socket.part === 'forearmR') || (socket?.id === 'offhand' && socket.part === 'forearmL'))
      || asset?.recipe.id === 'black-gold-knight' && socket?.id === 'grip' && socket.part === 'sword-hand';
  }
  function updateAttachment() {
    const socket = asset?.recipe.sockets.find(s => s.id === socketSelect.value), hand = handMount();
    const testing = document.querySelector<HTMLInputElement>('#attachment-test')!;
    document.querySelector<HTMLElement>('#attachment-test-label')!.hidden = Boolean(hand) || !socket;
    document.querySelector('#attachment-note')!.textContent = !socket ? 'This asset has no attachment points.' : hand ? `Hand mount · ${socket.part}. Preview adds a separate sword; it does not change your asset.` : `${socket.id} belongs to ${socket.part}. This is not a verified hand mount. Use a hand point for a weapon, or explicitly enable a placement test.`;
    document.querySelector<HTMLButtonElement>('#character-equip')!.disabled = !socket || dirty || busy || attachmentLoading || (!hand && !testing.checked);
    document.querySelector<HTMLButtonElement>('#character-unequip')!.disabled = !equipment && !attachmentLoading;
  }
  function clearEquipment() {
    equipmentRequest++; attachmentLoading = false; equipment?.dispose(); equipment = undefined; equippedSocketId = undefined;
    delete document.body.dataset.equipmentReady; updateAttachment();
  }
  document.querySelector<HTMLInputElement>('#attachment-test')!.onchange = updateAttachment;
  document.querySelector<HTMLButtonElement>('#character-equip')!.onclick = () => { void equip(); };
  document.querySelector<HTMLButtonElement>('#character-unequip')!.onclick = clearEquipment;
  document.querySelector<HTMLButtonElement>('#character-frame')!.onclick = () => {
    if (!rig) return;
    const bounds = rig.root.getHierarchyBoundingVectors(true, mesh => mesh.isVisible && mesh.isEnabled());
    camera.target.copyFrom(bounds.min.add(bounds.max).scale(.5)); reviewDiameter = bounds.max.subtract(bounds.min).length(); fitView();
  };
  document.querySelector<HTMLButtonElement>('#character-reset')!.onclick = () => {
    clearEquipment(); play.checked = false; clips.value = ''; changeClip(); explode.value = '0'; layoutParts(0); showSockets.checked = false;
    socketMarkers.forEach(marker => { marker.isVisible = false; });
    document.querySelector<HTMLInputElement>('#attachment-test')!.checked = false; updateAttachment();
    camera.alpha = Math.PI / 4; camera.beta = 1.1; review.value = 'three-quarter';
    document.querySelector<HTMLButtonElement>('#character-frame')!.click();
  };
  const keyboard = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]'))) return;
    if (event.key.toLowerCase() === 'z') { event.preventDefault(); changeHistory(event.shiftKey ? 'redo' : 'undo'); }
    else if (event.key.toLowerCase() === 'y') { event.preventDefault(); changeHistory('redo'); }
  };
  window.addEventListener('keydown', keyboard);
  function presentation():ProjectPresentation{return{alpha:camera.alpha,beta:camera.beta,radius:camera.radius,target:camera.target.asArray(),viewHeight:camera.orthoTop!-camera.orthoBottom!,pixelHeight:Number(document.querySelector<HTMLSelectElement>('#character-resolution')!.value),clip:clips.value||null,time:clips.value?Number(time.value):0,overlay:reference.snapshot().overlay};}
  async function runProject(job:(p:ReviewProject)=>void|Promise<void>){if(!project||dirty||busy)return;const version=++requestVersion;reference.cancelPending();busy=true;projectPanel.clearError();inspect();try{await job(project);}catch(error){if(!disposed&&version===requestVersion)projectPanel.error(error);}finally{if(!disposed&&version===requestVersion){busy=false;inspect();}}}
  async function openProject(file:File){
    const version=++requestVersion;store?.cancelPending();reference.cancelPending();busy=true;projectPanel.clearError();inspect();let prepared:Awaited<ReturnType<typeof reference.prepare>>|undefined;
    try{
      if(file.size>PROJECT_LIMITS.bytes)throw new Error('Project exceeds 24 MB');const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()),loaded=await ReviewProject.open(text);
      for(const evidence of loaded.project.snapshot.evidence){const bitmap=await createImageBitmap(new Blob([decodeBytes(evidence.image.data!,1000000)],{type:'image/png'}));try{if(bitmap.width!==evidence.image.width||bitmap.height!==evidence.image.height)throw new Error('Evidence raster dimensions mismatch');}finally{bitmap.close();}}
      prepared=await reference.prepare({image:loaded.project.snapshot.intake.reference,overlay:loaded.project.snapshot.presentation.overlay});
      if(disposed||version!==requestVersion)return;
      mountAsset(loaded.asset,false);store=loaded.store;project=loaded.project;textarea.value=store.snapshot.text;builtText=textarea.value;dirty=false;
      comparison.reset(store.snapshot);prepared.commit();const p=project.snapshot.presentation;clips.value=p.clip??'';play.checked=false;elapsed=p.time;time.max=String(durations.get(clips.value)?.duration??1);time.value=String(p.time);if(p.clip)rig?.sampleClip(p.clip,p.time);else rig?.stop();
      camera.alpha=p.alpha;camera.beta=p.beta;camera.radius=p.radius;camera.target.set(...p.target as [number,number,number]);stage.setViewHeight(p.viewHeight);document.querySelector<HTMLSelectElement>('#character-resolution')!.value=String(p.pixelHeight);stage.setPixelHeight(p.pixelHeight);review.value='custom';
      const aspect=scene.getEngine().getRenderWidth(true)/Math.max(1,scene.getEngine().getRenderHeight(true));reviewDiameter=p.viewHeight*Math.min(1,aspect)/1.2;
    }catch(error){if(!disposed&&version===requestVersion)projectPanel.error(error);}finally{prepared?.dispose();if(!disposed&&version===requestVersion){busy=false;inspect();}}
  }
  workspace = createStudioWorkspace(document.querySelector<HTMLElement>('#editor-inspector')!);
  loadFixture('warden');
  return { modelFingerprint() {
    if (!measureImports || !rig) throw new Error('Model fingerprint requires an imported model');
    return modelFingerprint(collectRigMeshes(rig.root).filter(mesh => !socketMarkers.includes(mesh)));
  }, diagnostics() {
    const socket = rig?.sockets.get(socketSelect.value), anchor = equipment?.sockets.get('grip');
    socket?.computeWorldMatrix(true); anchor?.computeWorldMatrix(true);
    return {
      sourceHash: store?.snapshot.hash ?? null, socketPosition: socket?.getAbsolutePosition().asArray(),
      attachmentAnchor: anchor?.getAbsolutePosition().asArray(), lastEditMs,
      ...(importTrace?.readyRenderAt !== undefined && rig && asset ? { modelImport: {
        ...importTrace, revision, id: asset.recipe.id, ...asset.metrics,
        ...modelGeometryStats(collectRigMeshes(rig.root).filter(mesh => !socketMarkers.includes(mesh))),
      } } : {}),
    };
  }, dispose() {
    if (disposed) return;
    disposed = true; abort.abort(); previewAbort?.abort(); runtime?.dispose();
    scene.onBeforeRenderObservable.remove(observer); selectionReview.dispose();
    importRenderObserver?.remove();
    scene.getEngine().onResizeObservable.remove(fitObserver);
    store?.cancelPending(); geometry.dispose(); comparison.dispose(); animation.dispose(); topology.dispose(); structure.dispose(); reference.dispose();projectPanel.dispose(); inspector.dispose(); workspace?.dispose(); window.removeEventListener('keydown', keyboard);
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
