import type { CharacterRecipeV1, CharacterAssetIssue } from '@voxkera/engine-recipe';

// Local editor protocol, not an extension to CharacterRecipeV1 or an engine API.
export const animationCommandFields: Record<string, string[]> = {
  'add-clip': ['clip'], 'set-clip': ['clipId', 'id', 'duration', 'loop'], 'remove-clip': ['clipId'],
  'add-track': ['clipId', 'track'], 'set-track': ['clipId', 'partId', 'part', 'interpolation'],
  'remove-track': ['clipId', 'partId'],
  'add-key': ['clipId', 'partId', 'key'], 'set-key': ['clipId', 'partId', 'keyIndex', 'key'],
  'remove-key': ['clipId', 'partId', 'keyIndex'],
  'add-event': ['clipId', 'event'], 'set-event': ['clipId', 'eventIndex', 'event'],
  'remove-event': ['clipId', 'eventIndex'],
};
type Clip = CharacterRecipeV1['clips'][number];
const missing = (path: string, message: string): CharacterAssetIssue => ({ path, code: 'EditTargetMissing', message });
const indexExists = (index: unknown, length: number): index is number => Number.isInteger(index) && Number(index) >= 0 && Number(index) < length;

/** Mutates only a transaction's private clone. Public compilation validates the final result. */
export function applyAnimationEdit(recipe: CharacterRecipeV1, command: Record<string, unknown>): CharacterAssetIssue | undefined {
  const type = command.type;
  if (type === 'add-clip') { recipe.clips.push(command.clip as Clip); return; }
  const clipIndex = recipe.clips.findIndex(clip => clip.id === command.clipId), clip = recipe.clips[clipIndex];
  if (!clip) return missing('/clips', 'Clip does not exist');
  const path = `/clips/${clipIndex}`;
  if (type === 'remove-clip') { recipe.clips.splice(clipIndex, 1); return; }
  if (type === 'set-clip') {
    clip.id = command.id as string; clip.duration = command.duration as number; clip.loop = command.loop as boolean; return;
  }
  // Event IDs may repeat in v1. Index + baseHash identifies the authored occurrence.
  if (type === 'add-event' || type === 'set-event' || type === 'remove-event') {
    const events = clip.events ?? [];
    if (type === 'add-event') events.push(command.event as NonNullable<Clip['events']>[number]);
    else {
      if (!indexExists(command.eventIndex, events.length)) return missing(`${path}/events`, 'Event index does not exist');
      if (type === 'remove-event') events.splice(command.eventIndex, 1);
      else events[command.eventIndex] = command.event as NonNullable<Clip['events']>[number];
    }
    // Retiming explicitly maintains chronological source order. Equal event times are legal.
    events.sort((a, b) => a.time - b.time); clip.events = events; return;
  }
  if (type === 'add-track') { clip.tracks.push(command.track as Clip['tracks'][number]); return; }
  const trackIndex = clip.tracks.findIndex(track => track.part === command.partId), track = clip.tracks[trackIndex];
  if (!track) return missing(`${path}/tracks`, 'Part track does not exist');
  if (type === 'remove-track') { clip.tracks.splice(trackIndex, 1); return; }
  if (type === 'set-track') { track.part = command.part as string; track.interpolation = command.interpolation as typeof track.interpolation; return; }
  if (type === 'add-key') track.keys.push(command.key as typeof track.keys[number]);
  else {
    if (!indexExists(command.keyIndex, track.keys.length)) return missing(`${path}/tracks/${trackIndex}/keys`, 'Key index does not exist');
    if (type === 'remove-key') track.keys.splice(command.keyIndex, 1);
    else track.keys[command.keyIndex] = command.key as typeof track.keys[number];
  }
  // Duplicate times, non-finite values, empty tracks and ceilings still fail engine validation.
  track.keys.sort((a, b) => a.time - b.time);
}
