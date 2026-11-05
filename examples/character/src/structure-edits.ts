import type { CharacterRecipeV1, CharacterAssetIssue } from '@voxkera/engine-recipe';

export const structureCommandFields: Record<string, string[]> = {
  'add-part': ['part'], 'rename-part': ['partId', 'id'], 'remove-part': ['partId', 'cascade'],
  'add-socket': ['socket'], 'rename-socket': ['socketId', 'id'], 'remove-socket': ['socketId'],
  'set-socket-owner': ['socketId', 'partId'],
};
export interface SelectionRemap { parts: readonly (readonly [string, string])[]; sockets: readonly (readonly [string, string])[] }
export const invertSelection = (map: SelectionRemap): SelectionRemap => ({
  parts: map.parts.map(([a, b]) => [b, a]), sockets: map.sockets.map(([a, b]) => [b, a]),
});
const issue = (code: string, path: string, message: string): CharacterAssetIssue => ({ code, path, message });

/** Preview the full deletion scope. Counts are derived from the same IDs as the command. */
export function partRemoval(recipe: CharacterRecipeV1, partId: string) {
  const ids = new Set([partId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const part of recipe.parts) if (part.parent && ids.has(part.parent) && !ids.has(part.id)) { ids.add(part.id); changed = true; }
  }
  const sockets = recipe.sockets.filter(s => ids.has(s.part)).length;
  const tracks = recipe.clips.reduce((n, c) => n + c.tracks.filter(t => ids.has(t.part)).length, 0);
  const clips = recipe.clips.filter(c => c.tracks.every(t => ids.has(t.part))).length;
  const directReferences = recipe.parts.some(p => p.parent === partId) || recipe.sockets.some(s => s.part === partId) || recipe.clips.some(c => c.tracks.some(t => t.part === partId));
  return { ids, sockets, tracks, clips, directReferences };
}

/** Only a transaction's clone is changed; public compilation checks the complete result. */
export function applyStructureEdit(recipe: CharacterRecipeV1, command: Record<string, unknown>): CharacterAssetIssue | undefined {
  const type = command.type;
  if (type === 'add-part') { recipe.parts.push(command.part as typeof recipe.parts[number]); return; }
  if (type === 'add-socket') { recipe.sockets.push(command.socket as typeof recipe.sockets[number]); return; }
  if (type === 'rename-socket' || type === 'remove-socket' || type === 'set-socket-owner') {
    const index = recipe.sockets.findIndex(s => s.id === command.socketId), socket = recipe.sockets[index];
    if (!socket) return issue('EditTargetMissing', '/sockets', 'Attachment point does not exist');
    if (type === 'remove-socket') { recipe.sockets.splice(index, 1); return; }
    if (type === 'set-socket-owner') { socket.part = command.partId as string; return; }
    if (recipe.sockets.some(s => s !== socket && s.id === command.id)) return issue('DuplicateId', `/sockets/${index}/id`, 'Attachment point ID is already in use');
    socket.id = command.id as string; return;
  }
  const index = recipe.parts.findIndex(p => p.id === command.partId), part = recipe.parts[index];
  if (!part) return issue('EditTargetMissing', '/parts', 'Part does not exist');
  if (type === 'rename-part') {
    if (recipe.parts.some(p => p !== part && p.id === command.id)) return issue('DuplicateId', `/parts/${index}/id`, 'Part ID is already in use');
    part.id = command.id as string;
    for (const child of recipe.parts) if (child.parent === command.partId) child.parent = command.id as string;
    for (const socket of recipe.sockets) if (socket.part === command.partId) socket.part = command.id as string;
    for (const clip of recipe.clips) for (const track of clip.tracks) if (track.part === command.partId) track.part = command.id as string;
    return;
  }
  if (typeof command.cascade !== 'boolean') return issue('InvalidCommand', `/parts/${index}`, 'cascade must be a boolean');
  const removal = partRemoval(recipe, part.id);
  if (!command.cascade && removal.directReferences) return issue('PartInUse', `/parts/${index}`, 'Part has children, attachment points or animation tracks. Reassign references first or explicitly delete the branch.');
  recipe.parts = recipe.parts.filter(p => !removal.ids.has(p.id));
  if (command.cascade) {
    recipe.sockets = recipe.sockets.filter(s => !removal.ids.has(s.part));
    for (const clip of recipe.clips) clip.tracks = clip.tracks.filter(t => !removal.ids.has(t.part));
    recipe.clips = recipe.clips.filter(c => c.tracks.length > 0);
  }
}
