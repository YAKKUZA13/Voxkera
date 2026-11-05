import type { RecipeStore, EditResult } from './recipe-store.js';
import { showIssues } from './source-navigation.js';

export function createCharacterInspector(panel: HTMLElement, actions: {
  store: () => RecipeStore | undefined;
  edit: (commands: unknown, baseHash?: string) => Promise<void>;
  history: (direction: 'undo' | 'redo') => void;
  navigate: (path: string) => void;
}) {
  const vector = (id: string, label: string, step = '.1') => `<label>${label}</label><div class="vector-fields">${['x', 'y', 'z'].map(axis => `<label class="axis axis-${axis}">${axis.toUpperCase()}<input id="${id}-${axis}" type="number" step="${step}" aria-label="${label} ${axis.toUpperCase()}"></label>`).join('')}</div>`;
  panel.innerHTML = `<div class="inspector-heading"><span class="eyebrow">Source inspector</span><h2 id="edit-part-title">Select a part</h2></div>
    <div class="history-controls"><button id="character-undo">Undo</button><button id="character-redo">Redo</button></div>
    <p id="editor-status" role="status">Import a recipe to edit its source.</p><pre id="editor-errors" role="alert"></pre>
    <fieldset id="editor-fields" disabled>
    <section data-page="model-transform">
    <label for="edit-parent">Parent</label><select id="edit-parent"></select><button id="edit-parent-apply">Change parent</button>
    ${vector('edit-pivot', 'Pivot')}<button id="edit-pivot-apply">Apply pivot</button>
    <p class="field-help">The pivot is the joint used for rotation. It does not move the shape at rest.</p></section>
    <section data-page="model-shape"><label for="edit-shape">Shape</label><select id="edit-shape"></select>
    <div id="edit-box">${vector('edit-min', 'Minimum', '1')}${vector('edit-max', 'Maximum', '1')}</div>
    <div id="edit-ellipsoid">${vector('edit-center', 'Center')}${vector('edit-radius', 'Radii')}</div>
    <button id="edit-shape-apply">Apply shape</button>
    <label for="edit-shape-color">Shape color</label><select id="edit-shape-color"></select><button id="edit-shape-color-apply">Assign color</button>
    <div class="history-controls"><button id="edit-add-box">Add box</button><button id="edit-remove-shape">Remove shape</button></div></section>
    <section data-page="model-color"><label for="edit-palette">Palette color (all uses)</label><select id="edit-palette"></select>${vector('edit-rgb', 'RGB', '.01')}<button id="edit-palette-apply">Apply palette color</button></section>
    <section data-page="model-socket"><h3 id="edit-socket-title">Attachment point</h3>${vector('edit-socket', 'Socket position')}<button id="edit-socket-apply">Apply socket</button></section>
    </fieldset><div id="agent-edits"><label for="editor-source-hash">Current source hash</label><input id="editor-source-hash" readonly aria-label="Current source hash"><label for="editor-patch">Import agent edits</label><input id="editor-patch" type="file" accept=".json,application/json"></div>`;
  const get = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const select = (id: string) => get<HTMLSelectElement>(`#${id}`);
  const input = (id: string) => get<HTMLInputElement>(`#${id}`);
  const values = (id: string) => ['x', 'y', 'z'].map(axis => input(`${id}-${axis}`).value.trim() === '' ? NaN : Number(input(`${id}-${axis}`).value));
  const set = (id: string, value: readonly number[]) => ['x', 'y', 'z'].forEach((axis, i) => { input(`${id}-${axis}`).value = String(value[i]); });
  let partId = '', socketId = '', locked = true;
  const apply = (command: Record<string, unknown>) => { if (!locked) void actions.edit([command]); };
  get<HTMLButtonElement>('#character-undo').onclick = () => actions.history('undo');
  get<HTMLButtonElement>('#character-redo').onclick = () => actions.history('redo');
  get<HTMLButtonElement>('#edit-pivot-apply').onclick = () => apply({ type: 'set-part-pivot', partId, value: values('edit-pivot') });
  get<HTMLButtonElement>('#edit-parent-apply').onclick = () => apply({ type: 'set-part-parent', partId, parentId: select('edit-parent').value || null });
  get<HTMLButtonElement>('#edit-socket-apply').onclick = () => apply({ type: 'set-socket-position', socketId, value: values('edit-socket') });
  get<HTMLButtonElement>('#edit-palette-apply').onclick = () => apply({ type: 'set-palette-color', paletteId: select('edit-palette').value, value: values('edit-rgb') });
  get<HTMLButtonElement>('#edit-shape-color-apply').onclick = () => apply({ type: 'set-shape-color', partId, shapeIndex: Number(select('edit-shape').value), color: select('edit-shape-color').value });
  get<HTMLButtonElement>('#edit-remove-shape').onclick = () => apply({ type: 'remove-shape', partId, shapeIndex: Number(select('edit-shape').value) });
  get<HTMLButtonElement>('#edit-add-box').onclick = () => {
    const recipe = actions.store()?.snapshot.recipe, part = recipe?.parts.find(p => p.id === partId);
    if (part && recipe) { const cell = part.pivot.map(Math.round); apply({ type: 'add-shape', partId, shape: { kind: 'box', min: cell, max: cell, color: recipe.palette[0]!.id } }); }
  };
  get<HTMLButtonElement>('#edit-shape-apply').onclick = () => {
    const shapeIndex = Number(select('edit-shape').value), shape = actions.store()?.snapshot.recipe.parts.find(p => p.id === partId)?.shapes[shapeIndex];
    if (shape?.kind === 'box') apply({ type: 'set-box-bounds', partId, shapeIndex, min: values('edit-min'), max: values('edit-max') });
    else if (shape) apply({ type: 'set-ellipsoid', partId, shapeIndex, center: values('edit-center'), radii: values('edit-radius') });
  };
  const shapeFields = () => {
    const shape = actions.store()?.snapshot.recipe.parts.find(p => p.id === partId)?.shapes[Number(select('edit-shape').value)];
    get('#edit-box').hidden = shape?.kind !== 'box'; get('#edit-ellipsoid').hidden = shape?.kind !== 'ellipsoid';
    get<HTMLButtonElement>('#edit-shape-apply').disabled = !shape; get<HTMLButtonElement>('#edit-remove-shape').disabled = !shape;
    if (!shape) return;
    select('edit-shape-color').value = shape.color;
    if (shape.kind === 'box') { set('edit-min', shape.min); set('edit-max', shape.max); }
    else { set('edit-center', shape.center); set('edit-radius', shape.radii); }
  };
  const paletteFields = () => { const color = actions.store()?.snapshot.recipe.palette.find(p => p.id === select('edit-palette').value); if (color) set('edit-rgb', color.color); };
  select('edit-shape').onchange = shapeFields; select('edit-palette').onchange = paletteFields;
  input('editor-patch').onchange = async () => {
    const file = input('editor-patch').files?.[0]; input('editor-patch').value = '';
    if (!file || locked) return;
    if (file.size > 1_000_000) { get('#editor-errors').textContent = '/ [InputLimit]: Edit file exceeds byte limit'; return; }
    try {
      const patch = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
      if (!patch || typeof patch.baseHash !== 'string' || Object.keys(patch).some(key => !['baseHash', 'commands'].includes(key))) throw new Error('Expected baseHash and commands');
      await actions.edit(patch.commands, patch.baseHash);
    } catch (error) { get('#editor-errors').textContent = '/ [InvalidPatch]: ' + String(error); }
  };
  return {
    refresh(store: RecipeStore | undefined, selectedPart: string, selectedSocket: string, dirty = false, busy = false) {
      partId = selectedPart; socketId = selectedSocket; locked = !store || dirty || busy;
      get<HTMLFieldSetElement>('#editor-fields').disabled = locked;
      get<HTMLButtonElement>('#character-undo').disabled = locked || !store?.undoCount;
      get<HTMLButtonElement>('#character-redo').disabled = locked || !store?.redoCount;
      input('editor-patch').disabled = locked;
      input('editor-source-hash').value = store?.snapshot.hash ?? '';
      get('#editor-status').textContent = busy ? 'Applying change…' : dirty ? 'Validate the JSON draft before editing parts.' : store ? `${store.undoCount} undo · ${store.redoCount} redo` : 'Import a recipe to edit its source.';
      const recipe = store?.snapshot.recipe, part = recipe?.parts.find(p => p.id === partId), socket = recipe?.sockets.find(s => s.id === socketId);
      get('#edit-part-title').textContent = part?.id ?? 'Select a part';
      if (part && recipe) {
        select('edit-parent').replaceChildren(new Option('Root (no parent)', ''), ...recipe.parts.filter(p => p.id !== partId).map(p => new Option(p.id, p.id)));
        select('edit-parent').value = part.parent ?? ''; set('edit-pivot', part.pivot);
        const previousShape = select('edit-shape').value, previousPalette = select('edit-palette').value;
        select('edit-shape').replaceChildren(...part.shapes.map((shape, i) => new Option(`${i + 1} · ${shape.kind}`, String(i))));
        if (previousShape !== '' && part.shapes[Number(previousShape)]) select('edit-shape').value = previousShape;
        for (const id of ['edit-shape-color', 'edit-palette']) select(id).replaceChildren(...recipe.palette.map(p => new Option(p.id, p.id)));
        if (recipe.palette.some(p => p.id === previousPalette)) select('edit-palette').value = previousPalette;
        shapeFields(); paletteFields();
      }
      get('#edit-socket-title').textContent = socket ? `Socket · ${socket.id}` : 'No socket selected';
      get<HTMLButtonElement>('#edit-socket-apply').disabled = !socket;
      if (socket) set('edit-socket', socket.position);
    },
    showResult(result: EditResult) { showIssues(get('#editor-errors'), result.ok ? [] : result.errors, actions.navigate); },
    error(message: string) { get('#editor-errors').textContent = message; },
    dispose() { panel.replaceChildren(); },
  };
}
