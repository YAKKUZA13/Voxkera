import { compileEdit } from '../../../research/geometry/compiler.mjs';
import { CHARACTER_LIMITS, loadCharacterRecipe, type CharacterRecipeV1, type CharacterAssetIssue } from '@voxkera/engine-recipe';
import { compileCharacterAsset, type CompiledCharacterAsset } from '@voxkera/voxel-core';
import { animationCommandFields, applyAnimationEdit } from './animation-edits.js';
import { structureCommandFields, applyStructureEdit, invertSelection, type SelectionRemap } from './structure-edits.js';
import { topologyCommandFields, applyTopologyEdit } from './topology-edits.js';

export interface GeometrySource { readonly base: string; readonly edit: string }
export interface RecipeSnapshot { readonly original?: string; readonly geometry?: GeometrySource; readonly recipe: CharacterRecipeV1; readonly text: string; readonly hash: string }
export type EditResult = { ok: true; snapshot: RecipeSnapshot; asset: CompiledCharacterAsset; selection: SelectionRemap }
  | { ok: false; errors: CharacterAssetIssue[] };
const rejected = (code: string, message: string): EditResult => ({ ok: false, errors: [{ path: '/', code, message }] });
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value); Object.values(value).forEach(freeze);
  }
  return value;
}
function historySize(s: RecipeSnapshot) {
  return s.text.length + (s.original?.length ?? 0) + (s.geometry ? s.geometry.base.length + s.geometry.edit.length : 0);
}
async function snapshot(recipe: CharacterRecipeV1, metadata: Pick<RecipeSnapshot, 'original'|'geometry'> = {}): Promise<RecipeSnapshot> {
  const clone = structuredClone(recipe);
  let text = JSON.stringify(clone, null, 2) + '\n';
  if (text.length > CHARACTER_LIMITS.jsonChars) text = JSON.stringify(clone);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return freeze({ ...metadata, recipe: clone, text, hash: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('') });
}
const commandFields: Record<string, string[]> = {
  ...animationCommandFields,
  ...structureCommandFields,
  ...topologyCommandFields,
  'set-part-pivot': ['partId', 'value'], 'set-part-parent': ['partId', 'parentId'],
  'set-socket-position': ['socketId', 'value'], 'set-palette-color': ['paletteId', 'value'],
  'set-box-bounds': ['partId', 'shapeIndex', 'min', 'max'],
  'set-ellipsoid': ['partId', 'shapeIndex', 'center', 'radii'],
  'set-shape-color': ['partId', 'shapeIndex', 'color'],
  'add-shape': ['partId', 'shape'], 'remove-shape': ['partId', 'shapeIndex'],
};

/** Source-only transactions. No Babylon objects, IO, gameplay, or executable patches. */
export class RecipeStore {
  private past: { snapshot: RecipeSnapshot; selection: SelectionRemap }[] = [];
  private future: typeof this.past = [];
  private generation = 0;
  private constructor(private current: RecipeSnapshot) {}
  get snapshot() { return this.current; }
  get undoCount() { return this.past.length; }
  get redoCount() { return this.future.length; }
  cancelPending() { this.generation++; }
  static async fromCompiled(asset: CompiledCharacterAsset, original?: string) {
    return new RecipeStore(await snapshot(asset.recipe, original ? {original} : {}));
  }
  get geometryBase() { return this.current.geometry?.base ?? this.current.original ?? this.current.text; }
  async applyGeometry(edit: string, expected: RecipeSnapshot): Promise<EditResult> {
    if (expected !== this.current) return rejected('SourceConflict', 'The preview changed');
    const generation = this.generation, base = this.geometryBase;
    const result = await compileEdit(base, edit);
    if (!result.ok) return result;
    if (!result.report.replacement) return rejected('EmptyEdit', 'Add an operation before applying');
    const loaded = loadCharacterRecipe(result.text);
    if (!loaded.ok) return loaded;
    const compiled = compileCharacterAsset(loaded.recipe);
    if (!compiled.ok) return compiled;
    const next = await snapshot(compiled.asset.recipe, {geometry: {base, edit}});
    if (generation !== this.generation || this.current !== expected) return rejected('SourceConflict', 'The preview changed');
    const selection: SelectionRemap = freeze({parts: [], sockets: []});
    // A parameter-only change can keep the same occupied cells.
    if (expected.geometry?.edit !== edit) {
      this.past.push({snapshot:expected, selection});
      this.current = next; this.future = []; this.generation++; this.trimHistory();
    }
    return {ok:true, snapshot:this.current, asset:compiled.asset, selection};
  }
  static async openGeometry(text: string) {
    if (text.length > 6_500_000) throw new Error('Geometry file exceeds the size limit');
    const source = JSON.parse(text);
    if (source?.kind !== 'studio-geometry' || source.version !== 1 ||
        Object.keys(source).length !== 4 || typeof source.base !== 'string' || typeof source.edit !== 'string')
      throw new Error('Expected a Studio geometry source');
    const created = await RecipeStore.create(source.base);
    if (!created.ok) return created;
    const {store} = created;
    const result = await store.applyGeometry(source.edit,store.snapshot);
    return result.ok ? {ok:true as const,store,asset:result.asset} : result;
  }
  geometryFile() {
    if (!this.current.geometry) throw new Error('Apply a geometry edit first');
    return JSON.stringify({kind:'studio-geometry',version:1,...this.current.geometry}) + '\n';
  }
  static async create(text: string) {
    const loaded = loadCharacterRecipe(text);
    if (!loaded.ok) return loaded;
    const compiled = compileCharacterAsset(loaded.recipe);
    if (!compiled.ok) return compiled;
    return { ok: true as const, store: await RecipeStore.fromCompiled(compiled.asset, text), asset: compiled.asset };
  }
  private trimHistory() {
    let chars = this.past.reduce((sum, item) => sum + historySize(item.snapshot), 0);
    while (this.past.length > 100 || chars > 4_000_000) chars -= historySize(this.past.shift()!.snapshot);
  }
  async apply(commands: unknown, baseHash = this.current.hash): Promise<EditResult> {
    if (baseHash !== this.current.hash) return rejected('SourceConflict', 'Source changed; obtain a new source hash before applying edits');
    if (!Array.isArray(commands) || !commands.length || commands.length > 64) return rejected('InvalidCommand', 'Provide 1..64 edit commands');
    const before = this.current, generation = this.generation, recipe = structuredClone(before.recipe);
    const parts = new Map(recipe.parts.map(p => [p.id, p.id])), sockets = new Map(recipe.sockets.map(s => [s.id, s.id]));
    let topologyCount = 0;
    try {
      for (const raw of commands) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return rejected('InvalidCommand', 'Edit command must be an object');
        const command = structuredClone(raw) as Record<string, unknown>, type = command.type;
        if (typeof type !== 'string' || !Object.hasOwn(commandFields, type)) return rejected('UnsupportedEdit', 'Unsupported edit command');
        const fields = commandFields[type]!;
        if (Object.keys(command).some(key => key !== 'type' && !fields.includes(key)) || fields.some(key => !Object.hasOwn(command, key))) return rejected('InvalidCommand', 'Edit command has missing or unknown fields');
        if (Object.hasOwn(topologyCommandFields, type)) {
          if (++topologyCount > 4) return rejected('TopologyBudget', 'At most four split/merge operations per transaction');
          const error = applyTopologyEdit(recipe, command); if (error) return { ok: false, errors: [error] };
          continue;
        }
        if (Object.hasOwn(structureCommandFields, type)) {
          const error = applyStructureEdit(recipe, command);
          if (error) return { ok: false, errors: [error] };
          if ((type === 'rename-part' || type === 'rename-socket') && typeof command.id === 'string') {
            const map = type === 'rename-part' ? parts : sockets, from = type === 'rename-part' ? command.partId : command.socketId;
            for (const [original, current] of map) if (current === from) map.set(original, command.id);
          }
          continue;
        }
        if (Object.hasOwn(animationCommandFields, type)) {
          const error = applyAnimationEdit(recipe, command);
          if (error) return { ok: false, errors: [error] };
          continue;
        }
        if (type === 'set-socket-position') {
          const socket = recipe.sockets.find(item => item.id === command.socketId);
          if (!socket) return rejected('EditTargetMissing', 'Socket does not exist');
          socket.position = command.value as typeof socket.position; continue;
        }
        if (type === 'set-palette-color') {
          const color = recipe.palette.find(item => item.id === command.paletteId);
          if (!color) return rejected('EditTargetMissing', 'Palette entry does not exist');
          color.color = command.value as typeof color.color; continue;
        }
        const part = recipe.parts.find(item => item.id === command.partId);
        if (!part) return rejected('EditTargetMissing', 'Part does not exist');
        if (type === 'set-part-pivot') { part.pivot = command.value as typeof part.pivot; continue; }
        if (type === 'set-part-parent') {
          if (command.parentId === null) delete part.parent;
          else part.parent = command.parentId as string;
          continue;
        }
        if (type === 'add-shape') { part.shapes.push(command.shape as CharacterRecipeV1['parts'][number]['shapes'][number]); continue; }
        const index = command.shapeIndex;
        if (!Number.isInteger(index) || Number(index) < 0 || Number(index) >= part.shapes.length) return rejected('EditTargetMissing', 'Shape index does not exist');
        const shape = part.shapes[Number(index)]!;
        if (type === 'remove-shape') { part.shapes.splice(Number(index), 1); continue; }
        if (type === 'set-shape-color') { shape.color = command.color as string; continue; }
        if (type === 'set-box-bounds' && shape.kind === 'box') { shape.min = command.min as typeof shape.min; shape.max = command.max as typeof shape.max; continue; }
        if (type === 'set-ellipsoid' && shape.kind === 'ellipsoid') { shape.center = command.center as typeof shape.center; shape.radii = command.radii as typeof shape.radii; continue; }
        return rejected('InvalidCommand', 'Shape kind does not match the edit');
      }
    } catch { return rejected('InvalidCommand', 'Edit contains invalid data'); }
    // The engine remains the authority for all value ranges, references and budgets.
    const compiled = compileCharacterAsset(recipe);
    if (!compiled.ok) return compiled;
    const next = await snapshot(compiled.asset.recipe);
    if (generation !== this.generation || this.current !== before) return rejected('SourceConflict', 'A newer edit or draft superseded this operation');
    const selection: SelectionRemap = freeze({ parts: [...parts].filter(([a, b]) => a !== b), sockets: [...sockets].filter(([a, b]) => a !== b) });
    if (next.hash !== before.hash) {
      this.past.push({ snapshot: before, selection: freeze(invertSelection(selection)) }); this.future = []; this.current = next; this.generation++; this.trimHistory();
    }
    return { ok: true, snapshot: this.current, asset: compiled.asset, selection };
  }
  undo(baseHash = this.current.hash): EditResult { return this.restore(this.past, this.future, baseHash); }
  redo(baseHash = this.current.hash): EditResult { return this.restore(this.future, this.past, baseHash); }
  private restore(from: typeof this.past, to: typeof this.past, baseHash: string): EditResult {
    if (baseHash !== this.current.hash) return rejected('SourceConflict', 'Source changed before history operation');
    const target = from.at(-1);
    if (!target) return rejected('EmptyHistory', 'No history step available');
    const compiled = compileCharacterAsset(target.snapshot.recipe);
    if (!compiled.ok) return compiled;
    from.pop(); to.push({ snapshot: this.current, selection: freeze(invertSelection(target.selection)) }); this.current = target.snapshot; this.generation++; this.trimHistory();
    return { ok: true, snapshot: target.snapshot, asset: compiled.asset, selection: target.selection };
  }
}
