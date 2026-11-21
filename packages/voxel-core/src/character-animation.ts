import type { CharacterClip } from '@voxkera/engine-recipe';

export interface CharacterPartPose {
  part: string;
  rotation: [number, number, number];
  translation: [number, number, number];
}

export interface CharacterPoseBlendOptions {
  /** Overlay influence, in [0,1]. Euler components use the same linear convention as clips. */
  weight?: number;
  /** Exact part IDs; does not implicitly include descendants. */
  mask?: readonly string[];
}

function checkedPose(pose: readonly CharacterPartPose[]): Map<string, CharacterPartPose> {
  if (!Array.isArray(pose)) throw new Error('Character pose must be an array');
  const result = new Map<string, CharacterPartPose>();
  for (const entry of pose) {
    if (!entry || typeof entry.part !== 'string' || !entry.part || result.has(entry.part)) throw new Error('Pose part IDs must be nonempty and unique');
    for (const value of [entry.rotation, entry.translation]) if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) throw new Error('Pose transforms must be finite triples');
    result.set(entry.part, entry);
  }
  return result;
}

/** Immutable rest-relative pose composition. Sparse overlays preserve untouched base parts. */
export function blendCharacterPoses(base: readonly CharacterPartPose[], overlay: readonly CharacterPartPose[], options: CharacterPoseBlendOptions = {}): CharacterPartPose[] {
  const weight = options.weight ?? 1;
  if (!Number.isFinite(weight) || weight < 0 || weight > 1) throw new Error('Pose blend weight must be in [0,1]');
  const first = checkedPose(base), second = checkedPose(overlay);
  const ids = new Set([...first.keys(), ...second.keys()]);
  let mask: Set<string> | undefined;
  if (options.mask !== undefined) {
    if (!Array.isArray(options.mask)) throw new Error('Pose mask must be an array');
    mask = new Set();
    for (const id of options.mask) {
      if (typeof id !== 'string' || !ids.has(id) || mask.has(id)) throw new Error('Pose mask IDs must be known and unique');
      mask.add(id);
    }
  }
  return [...ids].map(part => {
    const a = first.get(part), b = second.get(part);
    const influence = b && (!mask || mask.has(part)) ? weight : 0;
    const mix = (from: readonly number[] | undefined, to: readonly number[] | undefined): [number, number, number] => [0, 1, 2].map(axis => {
      const start = from?.[axis] ?? 0;
      return start * (1 - influence) + (to?.[axis] ?? start) * influence;
    }) as [number, number, number];
    return { part, rotation: mix(a?.rotation, b?.rotation), translation: mix(a?.translation, b?.translation) };
  });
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
