import type { RecipeStore } from './recipe-store.js';
import { partRemoval } from './structure-edits.js';

/** Structural actions share the model's source transaction path, including agent conflicts. */
export function createStructureInspector(actions: {
  store: () => RecipeStore | undefined;
  edit: (commands: unknown) => Promise<void>;
  selectPart: (id: string) => void;
  selectSocket: (id: string) => void;
  openShape: () => void;
}) {
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;
  const input = (id: string) => get<HTMLInputElement>(id), select = (id: string) => get<HTMLSelectElement>(id);
  const partPage = document.createElement('section'); partPage.dataset.page = 'model-parts';
  partPage.innerHTML = `<label for="structure-part-id">Selected part ID</label><div class="inline-action"><input id="structure-part-id" maxlength="64"><button id="structure-part-rename">Rename</button></div>
    <label for="structure-part-new">New child part ID</label><div class="inline-action"><input id="structure-part-new" maxlength="64" value="part-1"><button id="structure-part-add">Add child</button></div>
    <p class="field-help">Creates an empty part at the selected joint. Add its geometry in Shape.</p>
    <label><input id="structure-part-cascade" type="checkbox"> Delete branch and its references</label><p id="structure-part-removal" class="field-help"></p><button id="structure-part-remove">Delete part</button>`;
  get('editor-fields').append(partPage);
  const pointPage = document.querySelector<HTMLElement>('[data-page="model-socket"]')!;
  const position = document.createElement('section'); position.dataset.structurePage = 'position'; position.append(...pointPage.childNodes);
  pointPage.append(position);
  const pointNav = document.createElement('nav'); pointNav.className = 'point-subnav'; pointNav.setAttribute('aria-label', 'Attachment point tools'); pointPage.prepend(pointNav);
  const fields = [
    ['identity', `<label for="structure-socket-id">Point ID</label><div class="inline-action"><input id="structure-socket-id" maxlength="64"><button id="structure-socket-rename">Rename</button></div><label for="structure-socket-owner">Owner part</label><select id="structure-socket-owner"></select><button id="structure-socket-retarget">Change owner</button><p class="field-help">Keeps its absolute position at rest. During animation the point follows its new owner.</p>`],
    ['create', `<label for="structure-socket-new">New point ID</label><input id="structure-socket-new" maxlength="64" value="point-1"><label for="structure-socket-parent">Owner part</label><select id="structure-socket-parent"></select><p class="field-help">Starts at the owner's joint. Adjust its location in Position.</p><button id="structure-socket-add">Add point</button>`],
    ['delete', `<p id="structure-socket-removal" class="field-help"></p><button id="structure-socket-remove">Delete point</button><p class="field-help">Removes the point and its preview attachment. Geometry and animation tracks stay unchanged. Undo restores the source.</p>`],
  ];
  for (const [id, html] of fields) { const section = document.createElement('section'); section.dataset.structurePage = id; section.innerHTML = html!; pointPage.append(section); }
  let locked = true, partId = '', socketId = '', localPage = 'position';
  function open(id: string) {
    localPage = id;
    pointPage.querySelectorAll<HTMLElement>('[data-structure-page]').forEach(p => { p.hidden = p.dataset.structurePage !== id; });
    pointNav.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.structureOpen === id)));
  }
  for (const [id, title] of [['position', 'Position'], ['identity', 'Owner / ID'], ['create', 'Add'], ['delete', 'Remove']]) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = title!; b.dataset.structureOpen = id; b.onclick = () => open(id!); pointNav.append(b);
  }
  const bind = (id: string, command: () => Record<string, unknown>, after?: () => void) => {
    get<HTMLButtonElement>(id).onclick = async () => {
      if (locked) return;
      const hash = actions.store()?.snapshot.hash; await actions.edit([command()]);
      if (hash !== actions.store()?.snapshot.hash) after?.();
    };
  };
  let addedPart = '', addedSocket = '';
  const nextId = (prefix: string, ids: string[]) => { let n = 1; while (ids.includes(`${prefix}-${n}`)) n++; return `${prefix}-${n}`; };
  bind('structure-part-rename', () => ({ type: 'rename-part', partId, id: input('structure-part-id').value }));
  bind('structure-part-add', () => {
    const part = actions.store()!.snapshot.recipe.parts.find(p => p.id === partId)!; addedPart = input('structure-part-new').value;
    return { type: 'add-part', part: { id: addedPart, parent: partId, pivot: [...part.pivot], shapes: [] } };
  }, () => { input('structure-part-new').value = nextId('part', actions.store()!.snapshot.recipe.parts.map(p => p.id)); actions.selectPart(addedPart); actions.openShape(); });
  bind('structure-part-remove', () => ({ type: 'remove-part', partId, cascade: input('structure-part-cascade').checked }));
  bind('structure-socket-rename', () => ({ type: 'rename-socket', socketId, id: input('structure-socket-id').value }));
  bind('structure-socket-retarget', () => ({ type: 'set-socket-owner', socketId, partId: select('structure-socket-owner').value }));
  bind('structure-socket-add', () => {
    const part = actions.store()!.snapshot.recipe.parts.find(p => p.id === select('structure-socket-parent').value)!; addedSocket = input('structure-socket-new').value;
    return { type: 'add-socket', socket: { id: addedSocket, part: part.id, position: [...part.pivot] } };
  }, () => { input('structure-socket-new').value = nextId('point', actions.store()!.snapshot.recipe.sockets.map(s => s.id)); actions.selectSocket(addedSocket); open('position'); });
  bind('structure-socket-remove', () => ({ type: 'remove-socket', socketId }));
  function removal() {
    const recipe = actions.store()?.snapshot.recipe, part = recipe?.parts.find(p => p.id === partId);
    if (!recipe || !part) return;
    const scope = partRemoval(recipe, part.id), cascade = input('structure-part-cascade').checked;
    get('structure-part-removal').textContent = !part.parent ? 'The root cannot be deleted here. Choose a child part.' : cascade ? `Deletes ${scope.ids.size} parts, ${scope.sockets} points, ${scope.tracks} tracks and ${scope.clips} empty clips.` : scope.directReferences ? 'This part has references. Reassign them first, or explicitly select branch deletion above.' : `Deletes only ${part.id}.`;
    get<HTMLButtonElement>('structure-part-remove').disabled = !part.parent || (!cascade && scope.directReferences);
    get<HTMLButtonElement>('structure-part-remove').textContent = cascade ? 'Delete branch' : 'Delete part';
  }
  input('structure-part-cascade').onchange = removal; open(localPage);
  return { open, refresh(store: RecipeStore | undefined, selectedPart: string, selectedSocket: string, disabled: boolean) {
    const changedPart = selectedPart !== partId;
    if (changedPart) input('structure-part-cascade').checked = false;
    locked = !store || disabled; partId = selectedPart; socketId = selectedSocket;
    const recipe = store?.snapshot.recipe, part = recipe?.parts.find(p => p.id === partId), socket = recipe?.sockets.find(s => s.id === socketId);
    input('structure-part-id').value = part?.id ?? ''; input('structure-socket-id').value = socket?.id ?? '';
    for (const id of ['structure-socket-owner', 'structure-socket-parent']) {
      const previous = select(id).value; select(id).replaceChildren(...(recipe?.parts ?? []).map(p => new Option(p.id, p.id)));
      select(id).value = id === 'structure-socket-owner' ? socket?.part ?? '' : !changedPart && recipe?.parts.some(p => p.id === previous) ? previous : partId;
    }
    for (const id of ['structure-socket-rename', 'structure-socket-retarget', 'structure-socket-remove']) get<HTMLButtonElement>(id).disabled = !socket;
    get('structure-socket-removal').textContent = socket ? `Remove ${socket.id} from ${socket.part}?` : 'No point selected. Use Add to create one.';
    removal();
  }, dispose() { partPage.remove(); pointNav.remove(); } };
}
