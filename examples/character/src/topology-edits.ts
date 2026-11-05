import { compileCharacterAsset } from '@voxkera/voxel-core';
import type { CharacterAssetIssue, CharacterRecipeV1, CharacterShape } from '@voxkera/engine-recipe';

export const topologyCommandFields: Record<string, string[]> = {
  'split-part': ['partId', 'id', 'shapeIndices', 'socketIds', 'childIds', 'pivot'],
  'merge-parts': ['partId', 'targetId'],
};
const fail = (code: string, path: string, message: string): CharacterAssetIssue => ({ code, path, message });
function cells(recipe: CharacterRecipeV1, shapes: CharacterShape[]) {
  if (!shapes.length) return { ok: true as const, cells: new Set<string>() };
  const result = compileCharacterAsset({ ...recipe, parts: [{ id: 'partition', pivot: [0, 0, 0], shapes }], sockets: [], clips: [] });
  return result.ok ? { ok: true as const, cells: new Set(result.asset.character.root.voxels.map(v => `${v.x},${v.y},${v.z}`)) } : result;
}
function overlap(recipe: CharacterRecipeV1, a: CharacterShape[], b: CharacterShape[], path: string) {
  const left = cells(recipe, a); if (!left.ok) return left.errors[0];
  const right = cells(recipe, b); if (!right.ok) return right.errors[0];
  return [...left.cells].some(cell => right.cells.has(cell)) ? fail('OverlappingShapes', path, 'Occupied cells overlap. This operation would change voxel ownership or create duplicate surfaces.') : undefined;
}
type Track = CharacterRecipeV1['clips'][number]['tracks'][number];
const identity = (track: Track | undefined) => !track || track.keys.every(k => [...k.rotation, ...k.translation].every(v => v === 0));

/** Exact source operations: no animation baking, approximate pose samples or schema extensions. */
export function applyTopologyEdit(recipe: CharacterRecipeV1, command: Record<string, unknown>): CharacterAssetIssue | undefined {
  const index = recipe.parts.findIndex(p => p.id === command.partId), part = recipe.parts[index];
  if (!part) return fail('EditTargetMissing', '/parts', 'Source part does not exist');
  const path = `/parts/${index}`;
  if (command.type === 'split-part') {
    if (recipe.parts.some(p => p.id === command.id)) return fail('DuplicateId', path + '/id', 'New part ID is already in use');
    const indices = command.shapeIndices;
    if (!Array.isArray(indices) || !indices.length || indices.length > 64 || new Set(indices).size !== indices.length || indices.some(i => !Number.isInteger(i) || i < 0 || i >= part.shapes.length)) return fail('InvalidCommand', path + '/shapes', 'Choose unique existing shape indices');
    const sockets = command.socketIds, children = command.childIds;
    for (const [ids, valid] of [[sockets, recipe.sockets.filter(s => s.part === part.id).map(s => s.id)], [children, recipe.parts.filter(p => p.parent === part.id).map(p => p.id)]] as const) {
      if (!Array.isArray(ids) || ids.length > 128 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || !valid.includes(id))) return fail('InvalidCommand', path, 'Only directly owned points/children may move to the split part');
    }
    const selected = new Set(indices), moved = part.shapes.filter((_, i) => selected.has(i)), retained = part.shapes.filter((_, i) => !selected.has(i));
    const error = overlap(recipe, retained, moved, path + '/shapes'); if (error) return error;
    // The new child's rest transform cancels its absolute pivot. Parent motion remains on the original part.
    recipe.parts.splice(index + 1, 0, { id: command.id as string, parent: part.id, pivot: command.pivot as [number, number, number], shapes: moved });
    part.shapes = retained;
    for (const socket of recipe.sockets) if ((sockets as string[]).includes(socket.id)) socket.part = command.id as string;
    for (const child of recipe.parts) if ((children as string[]).includes(child.id)) child.parent = command.id as string;
    return;
  }
  const target = recipe.parts.find(p => p.id === command.targetId);
  if (!target || target === part) return fail('EditTargetMissing', path, 'Choose another existing merge target');
  const intoParent = part.parent === target.id, siblings = part.parent !== undefined && part.parent === target.parent;
  if (!intoParent && !siblings) return fail('IncompatibleHierarchy', path + '/parent', 'Merge into the direct parent or a sibling');
  const samePivot = part.pivot.every((v, axis) => v === target.pivot[axis]);
  for (const clip of recipe.clips) {
    const sourceTrack = clip.tracks.find(t => t.part === part.id), targetTrack = clip.tracks.find(t => t.part === target.id);
    if (intoParent ? !identity(sourceTrack) : !(identity(sourceTrack) && identity(targetTrack)) && !(samePivot && sourceTrack && targetTrack && JSON.stringify({ ...sourceTrack, part: '' }) === JSON.stringify({ ...targetTrack, part: '' }))) return fail('IncompatibleAnimation', path, `Clip '${clip.id}' has independent motion. Keep the parts separate or edit the animation explicitly.`);
  }
  const error = overlap(recipe, part.shapes, target.shapes, path + '/shapes'); if (error) return error;
  target.shapes.push(...part.shapes);
  for (const socket of recipe.sockets) if (socket.part === part.id) socket.part = target.id;
  for (const child of recipe.parts) if (child.parent === part.id) child.parent = target.id;
  for (const clip of recipe.clips) {
    const sourceTrack = clip.tracks.find(t => t.part === part.id), targetTrack = clip.tracks.find(t => t.part === target.id);
    if (sourceTrack && !targetTrack) sourceTrack.part = target.id; // Identity sibling/child track keeps clip timing/events intact.
    else clip.tracks = clip.tracks.filter(t => t.part !== part.id);
  }
  recipe.parts.splice(index, 1);
}
