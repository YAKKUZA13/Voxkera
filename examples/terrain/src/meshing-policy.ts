import { meshBufferBytes } from './mesh-buffers.js';
import type { MeshPriority } from './meshing-window.js';
import type { Fixture } from './world.js';

type Profile = { side: number; density: number; fixture: Fixture; masked: boolean };
type Observation = { ms?: number; bytes?: number; transfer?: boolean };

export function createMeshingPolicy(logicalCores: number) {
  const observations = new Map<string, Observation>();
  const deviceFactor = logicalCores <= 4 ? 1.35 : 1;
  const observation = ({ side, density, fixture, masked }: Profile) => {
    const key = `${side}:${Math.floor(density * 4)}:${fixture}:${masked}`;
    let value = observations.get(key);
    if (!value) { value = {}; observations.set(key, value); }
    return value;
  };
  return {
    estimate(profile: Profile) {
      const recent = observation(profile);
      // V04 mixed 16³ / 32³ and checker-16, with a conservative device factor for the first job.
      const baseline = profile.fixture === 'checkerboard' ? 5.3 : profile.density === 0 ? .12 : .75;
      const scale = (profile.side / 16) ** 3;
      const ms = recent.ms ?? baseline * scale * deviceFactor * (profile.masked ? .6 : 1);
      const faces = profile.fixture === 'checkerboard' ? 3 * profile.side ** 3 : profile.side ** 3 / 6;
      const bytes = recent.bytes ?? meshBufferBytes(Math.floor(faces * Math.min(1, profile.density * 2)));
      return { ms, bytes };
    },
    transfer(profile: Profile, estimatedMs: number, estimatedBytes: number,
      batchMs: number, warm: boolean, ageMs: number, priority: MeshPriority) {
      const recent = observation(profile);
      const cost = Math.max(estimatedMs, Math.min(batchMs, estimatedMs * 3));
      const coldPenalty = warm ? 0 : 1.5;
      const copyPenalty = estimatedBytes / (4 * 1024 * 1024);
      const visible = priority === 'visible-edit' || priority === 'visible';
      const threshold = (recent.transfer ? 1.8 : 2.5) + coldPenalty + copyPenalty + (visible && ageMs >= 17 ? .6 : 0);
      return recent.transfer = cost >= threshold;
    },
    observe(profile: Profile, ms: number, bytes: number) {
      const recent = observation(profile);
      recent.ms = recent.ms === undefined ? ms : recent.ms * .75 + ms * .25;
      recent.bytes = recent.bytes === undefined ? bytes : recent.bytes * .75 + bytes * .25;
    },
  };
}
