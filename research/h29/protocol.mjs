export const gate = { minimumPairs: 7, minimumWinningBlocks: 6, cpuDrawPhaseReduction: .20,
  frameP95Ratio: 1.15, h27MaxRegression: .05, rasterRgbChannelTolerance: 4, rasterMismatchFraction: .01,
  pickDepthTolerance: .001, frameBudgetMs: 1000 / 60 };
export const inputTicks = [1, 15, 30];
const MiB = 1024 ** 2;
export const caps = { logicalGeometryBytes: 128 * MiB, instanceBytes: 16 * MiB, stagingBytes: 160 * MiB,
  batchActors: 64, thinRanges: 8, maxDirtyFrameBytes: 32 * MiB, hybridMinimumRepeat: 4 };
export const variants = ['stock', 'mesh', 'instance', 'thin', 'static-merge', 'dynamic-merge', 'hybrid'];
const seed = 417;
const defaults = { seed, layout: 'layered-grid', count: 1000, geometryCount: 1, materialCount: 1,
  visibility: .25, motion: 'pan', update: 0 };
export const mainCases = [
  { id: 'scale-100', count: 100 },
  { id: 'scale-1000' },
  { id: 'scale-5000', count: 5000 },
  { id: 'scale-10000', count: 10000 },
  { id: 'diverse-1', update: .10 },
  { id: 'diverse-10', update: .10, geometryCount: 10 },
  { id: 'diverse-100', update: .10, geometryCount: 100 },
  { id: 'diverse-nearly-unique', update: .10, geometryCount: 900 },
  { id: 'mixed-25', update: .10, geometryCount: 10, materialCount: 4 },
  { id: 'mixed-05', update: .10, geometryCount: 10, materialCount: 4, visibility: .05 },
  { id: 'mixed-95', update: .10, geometryCount: 10, materialCount: 4, visibility: .95 },
  { id: 'updates-0', geometryCount: 10, materialCount: 4 },
  { id: 'updates-01', update: .01, geometryCount: 10, materialCount: 4 },
  { id: 'updates-50', update: .50, geometryCount: 10, materialCount: 4 },
  { id: 'updates-100', update: 1, geometryCount: 10, materialCount: 4 },
  { id: 'cluster-teleport-1000', update: .01, geometryCount: 10, materialCount: 4,
    layout: 'clustered-grid', motion: 'teleport' },
  { id: 'cluster-teleport-5000', count: 5000, update: .01, geometryCount: 10, materialCount: 4,
    layout: 'clustered-grid', motion: 'teleport' },
].map(spec => ({ ...defaults, ...spec }));

export const oracleCases = [
  { ...defaults, id: 'oracle-static', count: 36, materialCount: 2, visibility: .95, layout: 'w3-grid', motion: 'fixed' },
  { ...defaults, id: 'oracle-dirty-stock', count: 48, materialCount: 2, visibility: .25, update: .5 },
  { ...defaults, id: 'oracle-dirty', count: 64, geometryCount: 3, materialCount: 3, visibility: .95, update: .5, motion: 'fixed' },
  { ...defaults, id: 'oracle-teleport', count: 144, geometryCount: 3, materialCount: 2, visibility: .05, update: .1,
    layout: 'clustered-grid', motion: 'teleport' },
  { ...defaults, id: 'oracle-depth', count: 2, materialCount: 2, visibility: .95, layout: 'w3-grid', motion: 'fixed', overlap: true },
];
export const profileCases = ['scale-1000', 'scale-10000', 'diverse-nearly-unique', 'mixed-25', 'mixed-05', 'updates-100'];
export const counterCalibration = {
  strata: { 'scale-1000': ['stock', 'thin'], 'mixed-25': ['dynamic-merge'] },
  blocks: 5, frames: 32, maximumRelativeP95Difference: .05, clockResolutionMs: .1,
};

export function applyDepthOverlap(data) {
  for (const [id, z] of [[0, 1], [1, -1]]) {
    const row = data.rowById[id];
    data.bounds.set([0, 0, z], row * 4);
    data.matrices.set([0, 0, z], row * 16 + 12);
  }
}

