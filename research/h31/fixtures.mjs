export const seedBase = 417;
const KiB = 1024;
const MiB = KiB ** 2;
export const engineDefaults = Object.freeze({ workers: 2, maxQueuedJobs: 32, maxPreparedBytes: 32 * MiB,
  maxModelBytes: 8 * MiB, maxSourceBytes: MiB, frameBudgetMs: 4 });

export const browserAdmission = Object.freeze({
  maxActive: 2, maxWaiting: 32, agingMs: 250,
  totalBytes: 3 * MiB, byDomain: { source: 256 * KiB, scratch: 0, packet: 2 * MiB, gpu: 2 * MiB },
  readySlots: 2, readyBytes: 2048, keepOwnedMs: 60,
});

export const controlledAdmission = Object.freeze({
  maxActive: 2, maxWaiting: 32, agingMs: 75,
  totalBytes: 4 * MiB, byDomain: { source: 384 * KiB, scratch: MiB, packet: 2 * MiB, gpu: 2 * MiB },
  readySlots: 2, readyBytes: 1280 * KiB, networkSlots: 1, compileSlots: 2, uploadSlots: 1,
});

const sizes = {
  small: { source: 10 * KiB, scratch: 64 * KiB, packet: 32 * KiB, gpu: 30 * KiB, fetch: 2, compute: 8, publish: 4 },
  large: { source: 21755, scratch: 600 * KiB, packet: 820221, gpu: 814764, fetch: 6, compute: 32, publish: 22 },
  huge: { source: 256 * KiB, scratch: 2 * MiB, packet: 3 * MiB, gpu: 2 * MiB, fetch: 30, compute: 140, publish: 42 },
};
const controlledZero = {
  multiplier: 1, kind: 'mixed', burstMs: 200, steadyMs: 900, initialMs: 150,
  readySlowdown: 1, estimateFactor: 1,
};
export const controlledCases = [
  { id: 'uniform', kind: 'small' },
  { id: 'mixed' },
  { id: 'burst-2x', multiplier: 2 },
  { id: 'burst-5x', multiplier: 5 },
  { id: 'burst-10x', multiplier: 10 },
  { id: 'continuous', multiplier: 2, burstMs: 1500 },
  { id: 'slow-consumer', multiplier: 5, readySlowdown: 6 },
  { id: 'priority-and-aging', multiplier: 5, priorityMix: true },
  { id: 'oversized-between-small', kind: 'small', huge: true },
  { id: 'estimate-half', multiplier: 5, estimateFactor: .5 },
  { id: 'estimate-double', multiplier: 5, estimateFactor: 2 },
  { id: 'estimate-tenfold', multiplier: 5, estimateFactor: 10 },
  { id: 'fetch-error-retry', error: 'fetch', retry: true },
  { id: 'compute-error', error: 'compute' },
  { id: 'timeout-non-cooperative', timeout: true },
  { id: 'device-loss-fallback', loss: true },
  { id: 'generation-switch-late-worker', switchAt: 160 },
  { id: 'shared-leases', kind: 'small', share: true, multiplier: 5 },
  { id: 'cancel-stage-matrix', kind: 'small', cancelStages: true, readySlowdown: 8, multiplier: 5 },
].map(value => ({ ...controlledZero, ...value }));

export const browserCases = [
  { id: 'uniform', mix: 'small', multiplier: 1 },
  { id: 'mixed', mix: 'mixed', multiplier: 1 },
  { id: 'burst-2x', mix: 'mixed', multiplier: 2 },
  { id: 'burst-5x', mix: 'mixed', multiplier: 5 },
  { id: 'burst-10x', mix: 'mixed', multiplier: 10 },
  { id: 'continuous', mix: 'mixed', multiplier: 2, burstMs: 1250 },
  { id: 'slow-consumer', mix: 'mixed', multiplier: 5, consumerDelayMs: 48 },
  { id: 'priority-and-aging', mix: 'mixed', multiplier: 5, priorities: true },
  { id: 'generation-switch', mix: 'mixed', multiplier: 5, switchAt: 220 },
];

function rng(seed) {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

export function timeline({ sustainable, initialMs, burstMs, steadyMs, multiplier }) {
  const phase = (from, duration, offered) =>
    Array.from({ length: Math.floor(duration * offered / 1000) }, (_, index) =>
      Math.round(from + 1000 * index / offered));
  return [
    ...phase(0, initialMs, sustainable),
    ...phase(initialMs, burstMs, sustainable * multiplier),
    ...phase(initialMs + burstMs, steadyMs, sustainable),
  ];
}

const costs = ({ source, scratch, packet, gpu }) => ({ source, scratch, packet, gpu });
export function controlledTrace(fixture, seed) {
  const random = rng(seed);
  const sustainable = fixture.kind === 'small' ? 100 : 55;
  return timeline({ sustainable, ...fixture }).map((at, index) => {
    const type = fixture.huge && index === 3 ? 'huge' :
      fixture.kind === 'mixed' ? (random() < .5 ? 'small' : 'large') : fixture.kind;
    const shape = sizes[type], id = 'job-' + index;
    const late = fixture.timeout && index === 7;
    const cancellationStage = fixture.cancelStages ? ['queued', 'fetch', 'compute', 'ready', 'publish'][index] : undefined;
    return {
      id, at, type, generation: fixture.switchAt !== undefined && at >= fixture.switchAt ? 1 : 0,
      priority: fixture.priorityMix && index % 4 === 1 ? 'high' : 'normal',
      required: !fixture.priorityMix || index % 3 !== 2,
      estimate: Object.fromEntries(Object.entries(costs(shape)).map(([key, value]) => [key, Math.ceil(value * fixture.estimateFactor)])),
      actual: costs(shape), fetch: shape.fetch, compute: late ? 300 : shape.compute, publish: shape.publish * fixture.readySlowdown,
      error: index === 7 ? fixture.error : undefined, retry: index === 7 && fixture.retry === true,
      late, deviceLoss: fixture.loss && index === 7, cancellationStage,
      sourceId: fixture.share ? 'shared-' + Math.floor(index / 4) + ':source' : id + ':source',
      packetId: fixture.share ? 'shared-' + Math.floor(index / 4) + ':packet' : id + ':packet',
    };
  });
}

