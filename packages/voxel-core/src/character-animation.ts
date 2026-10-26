import type { CharacterClip } from '@voxkera/engine-recipe';

export interface CharacterPartPose {
  part: string;
  rotation: [number, number, number];
  translation: [number, number, number];
}

/** Seconds; relative-to-rest YXZ Euler radians ([X,Y,Z], Babylon yaw/pitch/roll). */
export function sampleCharacterClip(clip: CharacterClip, time: number): CharacterPartPose[] {
  if (!Number.isFinite(time) || !Number.isFinite(clip.duration) || clip.duration <= 0) {
    throw new Error('Clip time and positive duration must be finite');
  }
  const elapsed = Math.max(0, time);
  const t = clip.loop ? elapsed % clip.duration : Math.min(elapsed, clip.duration);
  return clip.tracks.map(track => {
    const first = track.keys[0];
    if (!first) throw new Error('Cannot sample an empty track; validate the character recipe first');
    let a = first, b = first;
    for (const key of track.keys) {
      if (key.time <= t) { a = key; b = key; }
      else { b = key; break; }
    }
    const blend = track.interpolation === 'step' || a.time === b.time ? 0
      : Math.max(0, Math.min(1, (t - a.time) / (b.time - a.time)));
    const lerp = (from: number[], to: number[]) => from.map((value, axis) => value + (to[axis]! - value) * blend) as [number, number, number];
    return { part: track.part, rotation: lerp(a.rotation, b.rotation), translation: lerp(a.translation, b.translation) };
  });
}
