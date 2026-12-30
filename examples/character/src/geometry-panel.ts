import { characterShapeBounds, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { bindEdit, compileEdit } from '../../../research/geometry/compiler.mjs';
import { downloadText } from './chat-io.js';
import type { RecipeStore, RecipeSnapshot } from './recipe-store.js';

export function createGeometryPanel(
  host: HTMLElement,
  actions: {
    apply: (edit: string, expected: RecipeSnapshot) => Promise<void>;
    open: (file: File) => Promise<void>;
  },
) {
  host.innerHTML = `
    <fieldset id="geometry-controls">
    <h3>Local geometry</h3>
    <label>Open Studio source<input id="geometry-open" type="file" accept=".json"></label>
    <label>Load CLI edit for this base<input id="geometry-import" type="file" accept=".json"></label>
    <details><summary>Start from selected part</summary>
    <p id="geometry-target"></p>
    <div class="history-controls"><label>First index<input id="geometry-start" type="number" min="0" max="63" value="0"></label>
    <label>Count<input id="geometry-count" type="number" min="1" max="64" value="1"></label></div>
    <label>Operation<select id="geometry-kind">
      <option value="linearArray">Linear array</option><option value="circularArray">Circular array</option>
      <option value="mirror">Mirror</option><option value="sweep">Sweep</option>
      <option value="extrude">Extrude</option><option value="loft">Loft</option>
      <option value="revolve">Revolve</option><option value="difference">CSG · subtract</option>
      <option value="intersection">CSG · intersect</option><option value="union">CSG · union</option>
    </select></label>
    <button id="geometry-bind">Create draft</button>
    </details>
    <div id="geometry-parameters"></div>
    <label>Geometry edit JSON<textarea id="geometry-json" spellcheck="false" maxlength="65536" placeholder="Load an edit or create a draft"></textarea></label>
    <div class="history-controls"><button id="geometry-cost">Check cost</button><button id="geometry-apply" disabled>Apply</button></div>
    <output id="geometry-report" aria-live="polite"></output>
    <button id="geometry-save" disabled>Save editable source</button>
    <div class="history-controls"><button id="geometry-edit" disabled>Save CLI edit</button><button id="geometry-export" disabled>Bake V1</button></div>
    <p class="field-help">Save before editing V1 elsewhere. Only the Studio source keeps the base and controls together. Opening it starts a new review.</p>
    </fieldset>`;
  const get = <T extends HTMLElement>(id: string) => host.querySelector<T>('#geometry-' + id)!;
  const button = (id: string) => get<HTMLButtonElement>(id);
  const input = (id: string) => get<HTMLInputElement>(id);
  const json = get<HTMLTextAreaElement>('json'),
    status = get('report'),
    fields = get('parameters');
  let current: RecipeSnapshot | undefined,
    base = '',
    part = '',
    revision = 0;
  let baked: string | undefined;
  const controls = get<HTMLFieldSetElement>('controls');
  function invalidate(clear = true) {
    revision++;
    if (clear) fields.replaceChildren();
    status.textContent = 'Check cost before applying.';
    baked = undefined;
    for (const id of ['apply', 'save', 'edit', 'export']) button(id).disabled = true;
  }
  function fail(error: unknown) {
    status.textContent = String(error);
  }
  async function check(text: string, replace = false) {
    const ticket = ++revision;
    try {
      const plan = await compileEdit(base, text, { estimateOnly: true });
      if (ticket !== revision) return;
      if (!plan.ok) return fail(JSON.stringify(plan.errors));
      if (replace) json.value = text;
      const { part, candidates, tests, available, parameters } = plan.estimate;
      fields.replaceChildren();
      parameters?.forEach(({ id, type, min, max, value }, i) => {
        const label = document.createElement('label'),
          field = document.createElement('input');
        label.textContent = id + ' · ' + min + ' … ' + max;
        field.type = 'number';
        field.min = String(min);
        field.max = String(max);
        field.step = type === 'integer' ? '1' : 'any';
        field.value = String(value);
        field.dataset.param = id;
        field.oninput = () => {
          invalidate(false);
          const edit = JSON.parse(json.value);
          edit.parameters[i].value = field.valueAsNumber;
          const pretty = JSON.stringify(edit, null, 2);
          json.value = pretty.length <= 65536 ? pretty : JSON.stringify(edit);
        };
        label.append(field);
        fields.append(label);
      });
      const summary =
        part +
        ' · ' +
        candidates +
        ' candidates · ' +
        tests +
        ' checks · ' +
        available +
        ' boxes available';
      status.textContent = summary;
      const result = await compileEdit(base, text);
      if (ticket !== revision) return;
      if (!result.ok) return fail(summary + '\n' + JSON.stringify(result.errors));
      const { replacement, metrics } = result.report;
      if (!replacement) return fail('Add at least one operation.');
      status.textContent =
        summary +
        '\n' +
        replacement.boxes +
        ' boxes · ' +
        replacement.voxels +
        ' replacement voxels\nModel · ' +
        metrics.voxels +
        ' voxels · ' +
        metrics.meshingCells +
        ' meshing cells';
      const saved = current?.geometry?.edit === text;
      button('apply').disabled = saved;
      for (const id of ['save', 'edit', 'export']) button(id).disabled = !saved;
      if (saved) baked = result.text;
    } catch (e) {
      if (ticket === revision) fail(e);
    }
  }
  json.oninput = () => invalidate();
  button('cost').onclick = () => {
    invalidate(false);
    void check(json.value);
  };
  button('bind').onclick = async () => {
    invalidate();
    const ticket = ++revision;
    const selection = {
      part,
      start: input('start').valueAsNumber,
      count: input('count').valueAsNumber,
    };
    const result = await bindEdit(base, selection);
    if (ticket !== revision) return;
    if (!result.ok) return fail(JSON.stringify(result.errors));
    const loaded = loadCharacterRecipe(base);
    if (!loaded.ok) return fail(JSON.stringify(loaded.errors));
    const shape = loaded.recipe.parts.find((p) => p.id === selection.part)!.shapes[
      selection.start
    ]!;
    const { min, max } = characterShapeBounds(shape);
    const center = min.map((v, i) => Math.round((v + max[i]) / 2));
    const kind = get<HTMLSelectElement>('kind').value;
    const draft = { ...result.edit, ...starter(kind, selection.part, center, shape.color) };
    invalidate();
    json.value = JSON.stringify(draft, null, 2);
    void check(json.value);
  };
  input('import').onchange = async () => {
    const file = input('import').files?.[0];
    input('import').value = '';
    if (!file) return;
    invalidate();
    const ticket = revision;
    try {
      if (file.size > 65536 * 4) throw new Error('EditSize');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (ticket === revision) await check(text.replace(/\r\n?/g, '\n'), true);
    } catch (e) {
      if (ticket === revision) fail(e);
    }
  };
  input('open').onchange = async () => {
    const file = input('open').files?.[0];
    input('open').value = '';
    if (file) await actions.open(file);
  };
  button('apply').onclick = () => {
    if (current) void actions.apply(json.value, current);
  };
  button('export').onclick = () => {
    if (current && baked)
      downloadText(current.recipe.id + '.baked.json', baked, 'application/json');
  };
  button('edit').onclick = () => {
    if (current?.geometry)
      downloadText(current.recipe.id + '.edit.json', current.geometry.edit, 'application/json');
  };
  let owner: RecipeStore | undefined;
  button('save').onclick = () => {
    if (owner && current?.geometry)
      downloadText(current.recipe.id + '.geometry.json', owner.geometryFile(), 'application/json');
  };
  return {
    refresh(store: RecipeStore | undefined, selected: string, locked: boolean) {
      controls.disabled = locked || !store;
      part = selected;
      get('target').textContent = part + ' · zero-based indices in the original base';
      if (store?.snapshot === current) return;
      invalidate();
      owner = store;
      current = store?.snapshot;
      base = store?.geometryBase ?? '';
      json.value = current?.geometry?.edit ?? '';
      if (current?.geometry) void check(current.geometry.edit);
      else
        status.textContent =
          'Load an edit for the exact original V1 or start from the selected part.';
    },
    dispose() {
      revision++;
      host.replaceChildren();
    },
  };
}

// Starter shapes are deliberately small and editable in the same CLI dialect.
function starter(kind: string, part: string, center: number[], color: string) {
  const selected = { kind: 'selected', part };
  const param = { param: 'size' };
  const square = [
    [-2, -2],
    [2, -2],
    [2, 2],
    [-2, 2],
  ];
  const extrude = {
    kind: 'extrude',
    axis: 'y',
    color,
    offset: center,
    polygon: square,
    interval: [0, param],
  };
  let operation: unknown;
  let id = 'size',
    value = 3,
    min = 1,
    max = 12;
  switch (kind) {
    case 'mirror':
      id = 'plane';
      value = center[0];
      min = -256;
      max = 256;
      operation = { kind, axis: 'x', at: param, input: selected };
      break;
    case 'linearArray':
    case 'circularArray':
      id = 'copies';
      value = 2;
      max = 8;
      operation = {
        kind,
        input: selected,
        count: param,
        ...(kind === 'linearArray' ? { step: [3, 0, 0] } : { axis: 'y', center: [0, 0, 0] }),
      };
      break;
    case 'sweep':
      operation = {
        kind,
        color,
        offset: center,
        knots: [
          [0, 0, 0, 2],
          [1, param, 0, 0.75],
        ],
      };
      break;
    case 'extrude':
      operation = extrude;
      break;
    case 'loft':
      operation = {
        kind,
        color,
        axis: 'y',
        offset: center,
        sections: [
          { at: 0, start: 0, polygon: square },
          {
            at: param,
            start: 0,
            polygon: [
              [-1, -1],
              [1, -1],
              [1, 1],
              [-1, 1],
            ],
          },
        ],
      };
      break;
    case 'revolve':
      operation = {
        kind,
        color,
        axis: 'y',
        center,
        profile: [
          [0, 0],
          [2, 0],
          [1, param],
          [0, param],
        ],
      };
      break;
    default:
      operation = { kind: 'csg', op: kind, left: selected, right: extrude };
  }
  param.param = id;
  return { operations: [operation], parameters: [{ id, type: 'integer', min, max, value }] };
}
