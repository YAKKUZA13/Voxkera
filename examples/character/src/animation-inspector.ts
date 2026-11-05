import type { RecipeStore } from './recipe-store.js';

/** Forms edit authored data through the same transaction/history path as agent patches. */
export function createAnimationInspector(panel: HTMLElement, actions: {
  store: () => RecipeStore | undefined;
  edit: (commands: unknown) => Promise<void>;
  selectClip: (id: string) => void;
  seek: (time: number) => void;
}) {
  const vector = (id: string, label: string) => `<label>${label}</label><div class="vector-fields">${['x', 'y', 'z'].map(axis => `<label class="axis axis-${axis}">${axis.toUpperCase()}<input id="${id}-${axis}" type="number" step="any" aria-label="${label} ${axis.toUpperCase()}"></label>`).join('')}</div>`;
  panel.innerHTML = `<details id="animation-editor"><summary>Animation source editor</summary>
    <fieldset id="animation-fields" disabled>
    <label for="animation-clip">Edit clip / preview</label><select id="animation-clip"></select>
    <section data-page="animate-clip">
    <label for="animation-new-id">New clip ID</label><input id="animation-new-id" maxlength="64" value="clip-1"><button id="animation-add-clip">Add clip on selected part</button>
    <fieldset id="animation-meta-fields"><label for="animation-id">Clip ID</label><input id="animation-id" maxlength="64">
    <label for="animation-duration">Duration (seconds)</label><input id="animation-duration" type="number" min="0.001" max="60" step="any">
    <label><input id="animation-loop" type="checkbox"> Loop</label>
    <div class="history-controls"><button id="animation-set-clip">Apply clip</button><button id="animation-remove-clip">Remove clip</button></div></fieldset></section>
    <div class="animation-track-picker"><label for="animation-track">Track</label><select id="animation-track"></select></div>
    <fieldset id="animation-clip-fields"><section data-page="animate-track">
    <label for="animation-part">Part / new track target</label><select id="animation-part"></select>
    <label for="animation-interpolation">Interpolation</label><select id="animation-interpolation"><option value="linear">Linear Euler</option><option value="step">Step</option></select>
    <button id="animation-set-track">Apply track</button><div class="history-controls"><button id="animation-add-track">Add track</button><button id="animation-remove-track">Remove track</button></div></section><section data-page="animate-key">
    <label for="animation-key">Key</label><select id="animation-key"></select>
    <label for="animation-key-time">Key time (seconds)</label><input id="animation-key-time" type="number" min="0" max="60" step="any">
    ${vector('animation-rotation', 'Rotation (radians)')}${vector('animation-translation', 'Translation')}
    <button id="animation-set-key">Apply key</button><div class="history-controls"><button id="animation-add-key">Add key</button><button id="animation-remove-key">Remove key</button></div><button id="animation-seek-key">Seek to selected key</button><p class="field-help">Rotation in radians; translation in grid units. Seek does not fire events.</p></section>
    <section data-page="animate-event"><label for="animation-event">Event occurrence</label><select id="animation-event"></select>
    <label for="animation-event-id">Event ID (notification only)</label><input id="animation-event-id" maxlength="64">
    <label for="animation-event-time">Event time (seconds)</label><input id="animation-event-time" type="number" min="0" max="60" step="any">
    <button id="animation-set-event">Apply event</button><div class="history-controls"><button id="animation-add-event">Add event</button><button id="animation-remove-event">Remove event</button></div></section>
    </fieldset></fieldset></details>`;
  const get = <T extends HTMLElement>(id: string) => panel.querySelector<T>(`#animation-${id}`)!;
  const input = (id: string) => get<HTMLInputElement>(id);
  const select = (id: string) => get<HTMLSelectElement>(id);
  const number = (id: string) => input(id).value.trim() === '' ? NaN : Number(input(id).value);
  const values = (id: string) => ['x', 'y', 'z'].map(axis => number(`${id}-${axis}`));
  const set = (id: string, v: number[]) => ['x', 'y', 'z'].forEach((axis, i) => { input(`${id}-${axis}`).value = String(v[i]); });
  let locked = true, clipId = '', partId = '', selectedPart = '', preferredTrack: string | undefined;
  const clip = () => actions.store()?.snapshot.recipe.clips.find(c => c.id === clipId);
  const track = () => clip()?.tracks.find(t => t.part === partId);
  const key = () => ({ time: number('key-time'), rotation: values('rotation'), translation: values('translation') });
  const event = () => ({ id: input('event-id').value, time: number('event-time') });
  const button = (id: string, command: () => Record<string, unknown>, after?: () => void) => {
    get<HTMLButtonElement>(id).onclick = async () => {
      if (locked) return;
      const before = actions.store()?.snapshot.hash;
      await actions.edit([command()]);
      if (before !== actions.store()?.snapshot.hash) after?.();
    };
  };
  const chooseClip = (id: string) => { actions.selectClip(id); };
  button('add-clip', () => ({ type: 'add-clip', clip: { id: input('new-id').value, duration: 1, loop: false,
    tracks: [{ part: selectedPart, interpolation: 'linear', keys: [{ time: 0, rotation: [0, 0, 0], translation: [0, 0, 0] }] }] } }),
  () => chooseClip(input('new-id').value));
  // Capture the requested ID before refresh replaces the form with the accepted source.
  let renamedClip = '';
  button('set-clip', () => { renamedClip = input('id').value; return { type: 'set-clip', clipId, id: renamedClip, duration: number('duration'), loop: input('loop').checked }; }, () => chooseClip(renamedClip));
  button('remove-clip', () => ({ type: 'remove-clip', clipId }));
  let requestedPart = '';
  const selectRequestedTrack = () => { select('track').value = requestedPart; trackFields(); };
  button('add-track', () => { requestedPart = select('part').value; return { type: 'add-track', clipId, track: { part: requestedPart, interpolation: select('interpolation').value,
    keys: [{ time: 0, rotation: [0, 0, 0], translation: [0, 0, 0] }] } }; }, selectRequestedTrack);
  button('set-track', () => { requestedPart = select('part').value; return { type: 'set-track', clipId, partId, part: requestedPart, interpolation: select('interpolation').value }; }, selectRequestedTrack);
  button('remove-track', () => ({ type: 'remove-track', clipId, partId }));
  button('add-key', () => ({ type: 'add-key', clipId, partId, key: key() }));
  button('set-key', () => ({ type: 'set-key', clipId, partId, keyIndex: Number(select('key').value), key: key() }));
  button('remove-key', () => ({ type: 'remove-key', clipId, partId, keyIndex: Number(select('key').value) }));
  button('add-event', () => ({ type: 'add-event', clipId, event: event() }));
  button('set-event', () => ({ type: 'set-event', clipId, eventIndex: Number(select('event').value), event: event() }));
  button('remove-event', () => ({ type: 'remove-event', clipId, eventIndex: Number(select('event').value) }));
  get<HTMLButtonElement>('seek-key').onclick = () => { const k = track()?.keys[Number(select('key').value)]; if (!locked && k) { actions.selectClip(clipId); actions.seek(k.time); } };
  const options = (id: string, entries: [string, string][]) => {
    const previous = id === 'track' && preferredTrack !== undefined ? preferredTrack : select(id).value;
    select(id).replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
    if (entries.some(([value]) => value === previous)) select(id).value = previous;
  };
  function keyFields() {
    const k = track()?.keys[Number(select('key').value)];
    if (k) { input('key-time').value = String(k.time); set('rotation', k.rotation); set('translation', k.translation); }
  }
  function eventFields() {
    const e = clip()?.events?.[Number(select('event').value)];
    input('event-id').value = e?.id ?? 'cue'; input('event-time').value = String(e?.time ?? 0);
    get<HTMLButtonElement>('set-event').disabled = !e; get<HTMLButtonElement>('remove-event').disabled = !e;
  }
  function trackFields() {
    partId = select('track').value;
    const t = track();
    if (t) { select('part').value = t.part; select('interpolation').value = t.interpolation; }
    options('key', (t?.keys ?? []).map((k, i) => [String(i), `${i + 1} · ${k.time} s`])); keyFields();
  }
  function clipFields() {
    const c = clip(); get<HTMLFieldSetElement>('clip-fields').disabled = !c; get<HTMLFieldSetElement>('meta-fields').disabled = !c;
    if (!c) return;
    input('id').value = c.id; input('duration').value = String(c.duration); input('loop').checked = c.loop;
    options('track', c.tracks.map(t => [t.part, t.part])); trackFields();
    options('event', (c.events ?? []).map((e, i) => [String(i), `${i + 1} · ${e.id} @ ${e.time} s`])); eventFields();
  }
  select('clip').onchange = () => chooseClip(select('clip').value);
  select('track').onchange = trackFields; select('key').onchange = keyFields; select('event').onchange = eventFields;
  return {
    remapParts(pairs: readonly (readonly [string, string])[]) { preferredTrack = pairs.find(([from]) => from === select('track').value)?.[1]; },
    refresh(store: RecipeStore | undefined, previewClip: string, part: string, disabled: boolean) {
      locked = !store || disabled; selectedPart = part;
      get<HTMLFieldSetElement>('fields').disabled = locked;
      const recipe = store?.snapshot.recipe;
      options('clip', (recipe?.clips ?? []).map(c => [c.id, c.id]));
      clipId = recipe?.clips.some(c => c.id === previewClip) ? previewClip : select('clip').value;
      select('clip').value = clipId;
      options('part', (recipe?.parts ?? []).map(p => [p.id, p.id])); clipFields(); preferredTrack = undefined;
    },
    dispose() { panel.replaceChildren(); },
  };
}
