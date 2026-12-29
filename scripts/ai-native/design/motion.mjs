// Local keyframes compose down the generated rig. Gear is rigidly inherited.
export function bossClips(chains, height) {
  const scale = height / 125;
  const poses = [
    ['idle', 3.2, [0, 0.25, 0.5, 0.75, 1], [0, 0.55, 1, 0.55, 0], 0.032, 1],
    ['walk', 1.2, [0, 0.25, 0.5, 0.75, 1], [0, 1, 0, -1, 0], 0.095, 1.5],
    ['hurt', 0.55, [0, 0.23, 0.64, 1], [0, -1, 0.2, 0], 0.13, 0.5],
    ['die', 1.6, [0, 0.2, 0.7, 1], [0, -0.2, 0.85, 1], 0.48, -12],
    ['boss-slam', 1, [0, 0.34, 0.5, 0.65, 1], [0, -0.85, 1, 0.74, 0], 0.52, 5],
    ['boss-sweep', 1, [0, 0.34, 0.5, 0.72, 1], [0, -1, 0.85, 1, 0], 0.49, 2],
    ['boss-ring', 1, [0, 0.33, 0.5, 0.72, 1], [0, -0.4, 1, 0.8, 0], 0.32, 4],
    ['boss-channel', 1, [0, 0.25, 0.5, 0.77, 1], [0, 0.5, 1, 0.65, 0], 0.36, 6],
  ];
  return poses.map(([id, duration, times, values, strength, rise]) => {
    const tracks = [];
    const walk = id === 'walk',
      slam = id === 'boss-slam',
      sweep = id === 'boss-sweep';
    function track(part, pose) {
      const rounded = (v) => v.map((n) => +n.toFixed(5));
      tracks.push({
        part,
        interpolation: 'linear',
        keys: times.map((t, i) => {
          const [rotation, translation = [0, 0, 0]] = pose(values[i]);
          return {
            time: +(t * duration).toFixed(5),
            rotation: rounded(rotation),
            translation: rounded(translation),
          };
        }),
      });
    }
    track('torso', (v) => [
      [0, sweep ? v * 0.45 : walk ? v * 0.045 : 0, 0],
      [0, scale * rise * (slam ? Math.max(0, -v) : Math.abs(v)), slam ? v * scale * 3 : 0],
    ]);
    track('helm', (v) => [[v * (slam ? 0.18 : 0.06), v * (sweep ? 0.22 : 0.04), 0]]);
    for (const [index, c] of chains.entries()) {
      const arm = c.kind === 'arm',
        leg = c.kind === 'stilt';
      const phase = walk && index % 2 ? -1 : 1;
      const factor = leg ? 0.24 : arm ? 1 : 0.56;
      for (const [i, name] of c.parts.entries()) {
        track(name, (v) => {
          const a = (v * phase * strength * factor) / (1 + i * 0.85);
          if (sweep) return [[a * 0.2, -a, 0]];
          if (slam || id === 'hurt' || walk)
            return [[a * (i ? -0.7 : 1), 0, -a * c.sign * (walk ? 0.35 : 0.73)]];
          return [[a * 0.35, 0, a * c.sign * (i ? -1 : 1)]];
        });
      }
    }
    return {
      id,
      duration,
      loop: walk || id === 'idle',
      tracks,
      ...(id.startsWith('boss-') ? { events: [{ id: 'impact', time: 0.5 }] } : {}),
    };
  });
}
