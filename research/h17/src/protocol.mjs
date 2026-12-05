export const profiles = {
  isolated: { coop: 'same-origin', coep: 'require-corp', workers: true },
  'no-headers': { workers: true },
  'coop-only': { coop: 'same-origin', workers: true },
  'coep-only': { coep: 'require-corp', workers: true },
  'worker-blocked': { coop: 'same-origin', coep: 'require-corp', workers: false },
};

export const cases = [
  { id: 'short', size: 128, seed: 17, lanes: 2, rounds: 1, warmup: 5, samples: 20 },
  { id: 'batch', size: 8192, seed: 29, lanes: 2, rounds: 24, warmup: 5, samples: 20 },
];
