import type { CharacterRecipeV1 } from '@voxkera/engine-recipe';
import type { RecipeSnapshot } from './recipe-store.js';

export interface SourceChange { label: string; path: string; partId?: string; before: unknown; after: unknown }
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Compare ID-bearing entities without treating every later array index as changed. */
export function compareSource(before: CharacterRecipeV1, after: CharacterRecipeV1): SourceChange[] {
  const changes: SourceChange[] = [];
  for (const section of ['parts', 'palette', 'sockets', 'clips'] as const) {
    const old = new Map<string, unknown>(before[section].map(item => [item.id, item]));
    const next = new Map<string, unknown>(after[section].map(item => [item.id, item]));
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      const a = old.get(id), b = next.get(id); if (equal(a, b)) continue;
      const index = after[section].findIndex(item => item.id === id);
      changes.push({ label: `${section} / ${id} · ${!old.has(id) ? 'added' : !next.has(id) ? 'removed' : 'modified'}`,
        path: index >= 0 ? `/${section}/${index}` : `/${section}`,
        ...(section === 'parts' && index >= 0 ? { partId: id } : {}), before: a, after: b });
    }
    const oldOrder = before[section].map(item => item.id).filter(id => next.has(id));
    const nextOrder = after[section].map(item => item.id).filter(id => old.has(id));
    if (!equal(oldOrder, nextOrder)) changes.push({ label: `${section} · order changed`, path: `/${section}`, before: oldOrder, after: nextOrder });
  }
  for (const key of Object.keys(after) as (keyof CharacterRecipeV1)[]) {
    if (['parts', 'palette', 'sockets', 'clips'].includes(key) || equal(before[key], after[key])) continue;
    changes.push({ label: `${key} · modified`, path: `/${key}`, before: before[key], after: after[key] });
  }
  return changes;
}

export function createSourceComparison(host: HTMLElement, navigate: (path: string) => void) {
  host.innerHTML = `<div class="inspector-section"><h3>Source changes</h3><p id="source-change-status" role="status"></p>
    <button id="source-pin-baseline">Use current source as baseline</button><div id="source-change-list"></div>
    <div id="source-change-detail" hidden><label>Before</label><pre id="source-before"></pre><label>After</label><pre id="source-after"></pre></div></div>`;
  const get = <T extends HTMLElement>(id: string) => host.querySelector<T>(`#${id}`)!;
  let baseline: RecipeSnapshot | undefined, current: RecipeSnapshot | undefined, blocked = true, selected = '';
  const summarize = (value: unknown) => value === undefined ? '(absent)' : JSON.stringify(value, null, 2);
  function refresh(snapshot: RecipeSnapshot | undefined, dirty = false) {
    current = snapshot; blocked = dirty || !snapshot;
    get<HTMLButtonElement>('source-pin-baseline').disabled = blocked;
    const changes = baseline && snapshot ? compareSource(baseline.recipe, snapshot.recipe) : [];
    const list = get('source-change-list'); list.replaceChildren(); get('source-change-detail').hidden = true;
    get('source-change-status').textContent = !snapshot ? 'Load a recipe to compare source.' : dirty ? 'Draft/edit pending · showing last validated source.'
      : changes.length ? `${changes.length} source changes · baseline ${baseline!.hash.slice(0, 12)}` : 'No source changes since baseline.';
    const show = (change: SourceChange) => {
      selected = change.label; get('source-change-detail').hidden = false;
      for (const [id, value] of [['source-before', change.before], ['source-after', change.after]] as const) {
        const text = summarize(value); get(id).textContent = text.length > 20000 ? text.slice(0, 20000) + '\n(Display truncated; export retains full source.)' : text;
      }
    };
    for (const change of changes) {
      const button = document.createElement('button'); button.className = 'source-change'; button.textContent = change.label;
      button.onclick = () => { show(change); navigate(change.path); }; list.append(button);
      if (change.label === selected) show(change);
    }
  }
  get<HTMLButtonElement>('source-pin-baseline').onclick = () => { if (!blocked && current) { baseline = current; selected = ''; refresh(current); } };
  return { refresh, reset(snapshot: RecipeSnapshot | undefined) { baseline = snapshot; selected = ''; refresh(snapshot); }, dispose() { baseline = current = undefined; host.replaceChildren(); } };
}
