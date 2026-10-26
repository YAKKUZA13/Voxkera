import { CHARACTER_LIMITS, characterRecipeSchema, type CharacterRecipeV1, type CharacterShape } from './character-schema.js';

export interface CharacterAssetIssue { path: string; code: string; message: string }
export type CharacterRecipeResult =
  | { ok: true; recipe: CharacterRecipeV1; candidateCells: number; meshingCells: number }
  | { ok: false; errors: CharacterAssetIssue[] };

export function characterShapeBounds(shape: CharacterShape): { min: number[]; max: number[] } {
  return shape.kind === 'box' ? { min: shape.min, max: shape.max } : {
    min: shape.center.map((value, axis) => Math.ceil(value - shape.radii[axis]!)),
    max: shape.center.map((value, axis) => Math.floor(value + shape.radii[axis]!)),
  };
}

const pointer = (path: readonly PropertyKey[]) => '/' + path.map(key => String(key).replace(/~/g, '~0').replace(/\//g, '~1')).join('/');

/** Fail before schema traversal if object callers supply oversized collection trees. */
function boundedCollections(input: unknown): boolean {
  const object = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const root = object(input);
  if (!root) return true; // structural validator reports the actual type error
  const bounded = (value: unknown, max: number) => !Array.isArray(value) || value.length <= max;
  if (!bounded(root.parts, CHARACTER_LIMITS.parts) || !bounded(root.clips, CHARACTER_LIMITS.clips)
    || !bounded(root.sockets, CHARACTER_LIMITS.sockets) || !bounded(root.palette, 32)) return false;
  if (Array.isArray(root.parts)) for (const part of root.parts) {
    if (!bounded(object(part)?.shapes, CHARACTER_LIMITS.shapesPerPart)) return false;
  }
  if (Array.isArray(root.clips)) for (const clip of root.clips) {
    if (!bounded(object(clip)?.events, 128)) return false;
    const tracks = object(clip)?.tracks;
    if (!bounded(tracks, CHARACTER_LIMITS.tracksPerClip)) return false;
    if (Array.isArray(tracks)) for (const track of tracks) {
      if (!bounded(object(track)?.keys, CHARACTER_LIMITS.keysPerTrack)) return false;
    }
  }
  return true;
}

export function validateCharacterRecipe(input: unknown): CharacterRecipeResult {
  if (!boundedCollections(input)) return { ok: false, errors: [{
    path: '/', code: 'CollectionLimit', message: 'Character collection exceeds host ceiling',
  }] };
  const parsed = characterRecipeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map(issue => ({
    path: pointer(issue.path), code: 'InvalidStructure', message: issue.message,
  })) };
  const recipe = parsed.data;
  const errors: CharacterAssetIssue[] = [];
  const add = (path: string, code: string, message: string) => errors.push({ path, code, message });
  const unique = (items: readonly { id: string }[], path: string) => {
    const ids = new Set<string>();
    items.forEach((item, index) => {
      if (ids.has(item.id)) add(`${path}/${index}/id`, 'DuplicateId', `Duplicate id '${item.id}'`);
      ids.add(item.id);
    });
    return ids;
  };
  const palette = unique(recipe.palette, '/palette');
  const partIds = unique(recipe.parts, '/parts');
  unique(recipe.sockets, '/sockets'); unique(recipe.clips, '/clips');
  if (recipe.parts.filter(part => part.parent === undefined).length !== 1) {
    add('/parts', 'RootCount', 'Exactly one root part is required');
  }
  const parents = new Map(recipe.parts.map(part => [part.id, part.parent]));
  let candidateCells = 0, meshingCells = 0;
  recipe.parts.forEach((part, index) => {
    const path = `/parts/${index}`;
    if (part.parent && !partIds.has(part.parent)) add(`${path}/parent`, 'UnknownPart', `Unknown parent '${part.parent}'`);
    const visiting = new Set<string>();
    let current: string | undefined = part.id;
    while (current !== undefined) {
      if (visiting.has(current)) { add(`${path}/parent`, 'HierarchyCycle', `Cycle at '${current}'`); break; }
      visiting.add(current); current = parents.get(current);
    }
    const partMin = [Infinity, Infinity, Infinity], partMax = [-Infinity, -Infinity, -Infinity];
    part.shapes.forEach((shape, shapeIndex) => {
      const shapePath = `${path}/shapes/${shapeIndex}`;
      if (!palette.has(shape.color)) add(`${shapePath}/color`, 'UnknownColor', `Unknown palette id '${shape.color}'`);
      if (shape.kind === 'box' && shape.min.some((value, axis) => value > shape.max[axis]!)) {
        add(shapePath, 'InvalidBounds', 'Box min must not exceed max');
      }
      const bounds = characterShapeBounds(shape);
      candidateCells += bounds.min.reduce((count, value, axis) => count * Math.max(0, bounds.max[axis]! - value + 1), 1);
      if (bounds.min.every((value, axis) => value <= bounds.max[axis]!)) {
        bounds.min.forEach((value, axis) => { partMin[axis] = Math.min(partMin[axis]!, value); });
        bounds.max.forEach((value, axis) => { partMax[axis] = Math.max(partMax[axis]!, value); });
      }
    });
    // Greedy meshing sweeps a part's entire AABB, not just occupied cells. Two
    // tiny, distant shapes must not bypass the work limit through sparse input.
    if (Number.isFinite(partMin[0])) meshingCells += partMin.reduce((volume, value, axis) => volume * (partMax[axis]! - value + 1), 1);
  });
  if (candidateCells === 0) add('/parts', 'EmptyGeometry', 'At least one candidate cell is required');
  if (candidateCells > recipe.budget.maxCandidateCells) {
    add('/budget/maxCandidateCells', 'CandidateBudget', `Projected ${candidateCells} candidate cells exceed budget`);
  }
  if (meshingCells > recipe.budget.maxMeshingCells) {
    add('/budget/maxMeshingCells', 'MeshingBudget', `Projected ${meshingCells} part AABB cells exceed meshing budget`);
  }
  recipe.sockets.forEach((socket, index) => {
    if (!partIds.has(socket.part)) add(`/sockets/${index}/part`, 'UnknownPart', `Unknown part '${socket.part}'`);
  });
  let totalKeys = 0;
  recipe.clips.forEach((clip, index) => {
    (clip.events ?? []).forEach((event, eventIndex, events) => {
      if (event.time > clip.duration || (eventIndex > 0 && event.time < events[eventIndex - 1]!.time)) {
        add(`/clips/${index}/events/${eventIndex}/time`, 'InvalidEventTime', 'Events must be time-ordered and within clip duration');
      }
    });
    const targets = new Set<string>();
    clip.tracks.forEach((track, trackIndex) => {
      const path = `/clips/${index}/tracks/${trackIndex}`;
      if (!partIds.has(track.part)) add(`${path}/part`, 'UnknownPart', `Unknown part '${track.part}'`);
      if (targets.has(track.part)) add(`${path}/part`, 'DuplicateTrack', 'One track per part per clip is allowed');
      targets.add(track.part); totalKeys += track.keys.length;
      track.keys.forEach((key, keyIndex) => {
        if (key.time > clip.duration || (keyIndex > 0 && key.time <= track.keys[keyIndex - 1]!.time)) {
          add(`${path}/keys/${keyIndex}/time`, 'InvalidKeyTime', 'Key times must increase strictly and stay within clip duration');
        }
      });
    });
  });
  if (totalKeys > CHARACTER_LIMITS.totalKeys) add('/clips', 'KeyBudget', 'Total animation key ceiling exceeded');
  if (new Set(recipe.quality.requiredViews).size !== recipe.quality.requiredViews.length) {
    add('/quality/requiredViews', 'DuplicateView', 'Review views must be unique');
  }
  return errors.length ? { ok: false, errors } : { ok: true, recipe, candidateCells, meshingCells };
}

/** Nonthrowing loader for untrusted JSON. Limits apply before JSON.parse or voxel work. */
export function loadCharacterRecipe(json: string): CharacterRecipeResult {
  if (json.length > CHARACTER_LIMITS.jsonChars) return { ok: false, errors: [{
    path: '/', code: 'InputLimit', message: 'Character JSON exceeds host text ceiling',
  }] };
  try { return validateCharacterRecipe(JSON.parse(json)); }
  catch { return { ok: false, errors: [{ path: '/', code: 'InvalidJson', message: 'Invalid character JSON' }] }; }
}
