import type { RecipeStore } from './recipe-store.js';

export function createTopologyInspector(actions: { store: () => RecipeStore | undefined; edit: (commands: unknown) => Promise<void>; select: (id: string) => void }) {
  const host = document.querySelector<HTMLElement>('[data-page="model-parts"]')!;
  const manage = document.createElement('section'); manage.dataset.partPage = 'manage'; manage.append(...host.childNodes); host.append(manage);
  const nav = document.createElement('nav'); nav.className = 'point-subnav'; host.prepend(nav);
  const split = document.createElement('section'); split.dataset.partPage = 'split';
  split.innerHTML = `<label for="topology-new-id">New child part ID</label><input id="topology-new-id" value="split-part" maxlength="64"><p class="field-help">Move shapes to a child. The original joint keeps its animation.</p><label>Shapes to move</label><div class="choice-list" id="topology-shapes"></div><button id="topology-select-all">Select all shapes</button><details><summary>Move points / children too</summary><div class="choice-list" id="topology-points"></div><div class="choice-list" id="topology-children"></div></details><button id="topology-split">Split selected shapes</button>`;
  const merge = document.createElement('section'); merge.dataset.partPage = 'merge';
  merge.innerHTML = `<label for="topology-target">Merge selected part into</label><select id="topology-target"></select><p class="field-help">Shapes, points and child parts move to the target. Independent motion or overlapping occupied cells prevents merging.</p><button id="topology-merge">Merge parts</button>`;
  host.append(split, merge);
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id)! as T;
  let partId = '', stamp = '', locked = true;
  function open(id: string) { host.querySelectorAll<HTMLElement>('[data-part-page]').forEach(p => { p.hidden = p.dataset.partPage !== id; }); nav.querySelectorAll<HTMLButtonElement>('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.partOpen === id))); }
  for (const [id, label] of [['manage', 'Manage'], ['split', 'Split'], ['merge', 'Merge']]) { const b = document.createElement('button'); b.type = 'button'; b.textContent = label!; b.dataset.partOpen = id; b.onclick = () => open(id!); nav.append(b); }
  const selected = (id: string) => [...get(id).querySelectorAll<HTMLInputElement>('input:checked')].map(i => i.value);
  get<HTMLButtonElement>('topology-select-all').onclick = () => get('topology-shapes').querySelectorAll<HTMLInputElement>('input').forEach(i => { i.checked = true; });
  get<HTMLButtonElement>('topology-split').onclick = async () => {
    const part = actions.store()?.snapshot.recipe.parts.find(p => p.id === partId); if (locked || !part) return;
    const id = get<HTMLInputElement>('topology-new-id').value, hash = actions.store()!.snapshot.hash;
    await actions.edit([{ type: 'split-part', partId, id, shapeIndices: selected('topology-shapes').map(Number), socketIds: selected('topology-points'), childIds: selected('topology-children'), pivot: [...part.pivot] }]);
    if (actions.store()!.snapshot.hash !== hash) { actions.select(id); open('merge'); }
  };
  get<HTMLButtonElement>('topology-merge').onclick = async () => {
    if (locked) return; const id = get<HTMLSelectElement>('topology-target').value, hash = actions.store()!.snapshot.hash;
    await actions.edit([{ type: 'merge-parts', partId, targetId: id }]); if (actions.store()!.snapshot.hash !== hash) { actions.select(id); open('manage'); }
  };
  function choices(id: string, rows: [string, string][]) {
    get(id).replaceChildren(...rows.map(([value, title]) => { const label = document.createElement('label'), input = document.createElement('input'); input.type = 'checkbox'; input.value = value; label.append(input, document.createTextNode(title)); return label; }));
  }
  open('manage');
  return { refresh(store: RecipeStore | undefined, selectedPart: string, disabled: boolean) {
    locked = !store || disabled; partId = selectedPart;
    const recipe = store?.snapshot.recipe, part = recipe?.parts.find(p => p.id === partId);
    if (!recipe || !part || stamp === `${store!.snapshot.hash}:${partId}`) return; stamp = `${store!.snapshot.hash}:${partId}`;
    choices('topology-shapes', part.shapes.map((s, i) => [String(i), `${i + 1} · ${s.kind} · ${s.color}`]));
    choices('topology-points', recipe.sockets.filter(s => s.part === partId).map(s => [s.id, `Point: ${s.id}`]));
    choices('topology-children', recipe.parts.filter(p => p.parent === partId).map(p => [p.id, `Child: ${p.id}`]));
    const candidates = recipe.parts.filter(p => p.id !== partId && (p.id === part.parent || part.parent !== undefined && p.parent === part.parent));
    get<HTMLSelectElement>('topology-target').replaceChildren(...candidates.map(p => new Option(p.id, p.id)));
    get<HTMLButtonElement>('topology-merge').disabled = candidates.length === 0;
    get<HTMLButtonElement>('topology-split').disabled = !part.shapes.length;
  }, dispose() { nav.remove(); split.remove(); merge.remove(); } };
}
