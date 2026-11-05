import type { CharacterRecipeV1 } from '@voxkera/engine-recipe';
import type { ProjectIssue } from './review-project.js';
import type { SelectionRemap } from './structure-edits.js';

/** Keep issue navigation on the same entity after renames/array removals. Deleted targets lose their link. */
export function rebaseReviewLinks(issues: ProjectIssue[], before: CharacterRecipeV1, after: CharacterRecipeV1, remap: SelectionRemap) {
  const renamed = (id: string, section: string) => (section === 'parts' ? remap.parts : section === 'sockets' ? remap.sockets : []).find(([from]) => from === id)?.[1] ?? id;
  for (const issue of issues) {
    if (issue.partId) issue.partId = renamed(issue.partId, 'parts');
    const match = /^\/(parts|sockets|clips)\/(\d+)(\/.*)?$/.exec(issue.path ?? '');
    if (!match) continue;
    const section = match[1] as 'parts' | 'sockets' | 'clips', index = Number(match[2]), previous = before[section][index];
    if (!previous) { issue.path = null; continue; }
    const nextIndex = after[section].findIndex(item => item.id === renamed(previous.id, section));
    if (nextIndex < 0) { issue.path = null; continue; }
    let suffix = match[3] ?? '';
    if (section === 'parts' && suffix.startsWith('/shapes/') && before.parts[index]!.shapes.length !== after.parts[nextIndex]!.shapes.length) { issue.path = null; continue; }
    const track = section === 'clips' && /^\/tracks\/(\d+)(\/.*)?$/.exec(suffix);
    if (track) {
      const oldTrack = before.clips[index]?.tracks[Number(track[1])];
      const nextTrackIndex = after.clips[nextIndex]!.tracks.findIndex(t => t.part === renamed(oldTrack?.part ?? '', 'parts'));
      if (nextTrackIndex < 0) { issue.path = null; continue; }
      suffix = `/tracks/${nextTrackIndex}${track[2] ?? ''}`;
    }
    issue.path = `/${section}/${nextIndex}${suffix}`;
  }
}
