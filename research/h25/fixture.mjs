import { cameraFrame, makeChunks, orthographicFrame } from './visibility.mjs';
import { createGrouping, groupingVersion } from './h29/grouping.mjs';
import { calibrateVisibility, calibratedFrame } from './h29/camera-calibration.mjs';

export const fixtureId = 'h25-placement/v1';
const rand = value => {
  let x = value >>> 0;
  x = Math.imul(x ^ x >>> 16, 0x45d9f3b);
  x = Math.imul(x ^ x >>> 16, 0x45d9f3b);
  return ((x ^ x >>> 16) >>> 0) / 2 ** 32;
};

export function sharedGrouping(config) {
  const grouping = createGrouping({ count: config.count, geometryCount: config.geometryCount,
    materialCount: config.materialCount, seed: config.seed, layout: config.sourceLayout ?? 'layered-grid' });
  return { ids: grouping.idsByRow, groupIds: grouping.groupByRow, zones: grouping.zoneByRow, bounds: grouping.bounds,
    matrices: grouping.matrices, geometryCount: grouping.geometryCount, materialCount: grouping.materialCount,
    provenance: groupingVersion, authored: grouping };
}

export function calibrateAuthored(config) {
  const { authored } = sharedGrouping(config);
  return calibrateVisibility(authored, { visibility: config.visibility, aspect: config.aspect,
    motion: config.motion === 'fly' ? 'pan' : config.motion, frames: config.frames ?? 48 });
}

function placement(id, visible, config) {
  const a = rand(id * 19 + config.seed), b = rand(id * 19 + config.seed + 11), c = rand(id * 19 + config.seed + 29);
  let z = 18 + c * 105;
  let normalizedX = (2 * a - 1) * .83;
  let normalizedY = (2 * b - 1) * .83;
  if (config.layout === 'clusters') {
    normalizedX = (Math.floor(a * 5) - 2) * .33 + (b - .5) * .16;
    normalizedY = (Math.floor(b * 4) - 1.5) * .37 + (c - .5) * .15;
    z = 24 + Math.floor(c * 7) * 13 + a * 4;
  } else if (config.layout === 'corridor') {
    normalizedX *= .47;
    normalizedY *= .33;
    z = 19 + 125 * (id % 997) / 997;
  } else if (config.layout === 'dense') {
    z = 6 + c * 15;
    normalizedX *= .72;
    normalizedY *= .62;
  }
  if (!visible) normalizedX = (a < .5 ? -1 : 1) * (1.3 + .82 * b);
  return [normalizedX * z * config.tanY * config.aspect, normalizedY * z * config.tanY, z];
}

export function buildWorld(config, grouping = sharedGrouping(config)) {
  const count = config.count;
  if (grouping.ids.length !== count || grouping.groupIds.length !== count || grouping.zones.length !== count ||
      grouping.bounds.length !== count * 4 || grouping.matrices.length !== count * 16) throw new Error('Invalid grouping dimensions');
  const groupCount = grouping.geometryCount * grouping.materialCount;
  if (!Number.isSafeInteger(groupCount) || groupCount < 1) throw new Error('Invalid group count');

  const sourceRows = Array.from({ length: count }, (_, row) => row);
  if (new Set(grouping.ids).size !== count) throw new Error('Grouping IDs must be unique');
  for (const group of grouping.groupIds) if (group >= groupCount) throw new RangeError('Grouping ID exceeds group table');
  const ranks = new Int32Array(count);
  if (config.layout !== 'h29-authored') sourceRows.sort((a, b) => rand(grouping.ids[a] * 111 + config.seed) - rand(grouping.ids[b] * 111 + config.seed));
  sourceRows.forEach((source, rank) => { ranks[source] = rank; });
  if (config.layout !== 'h29-authored') sourceRows.sort((a, b) => grouping.groupIds[a] - grouping.groupIds[b] ||
    grouping.zones[a] - grouping.zones[b] || grouping.ids[a] - grouping.ids[b]);

  const ids = new Uint32Array(count);
  const bounds = new Float32Array(count * 4), matrices = new Float32Array(count * 16);
  const groupByRow = new Uint32Array(count), live = new Uint8Array(count).fill(1);
  const groups = Array.from({ length: groupCount }, (_, id) => ({
    id, geometryId: Math.floor(id / grouping.materialCount), materialId: id % grouping.materialCount, start: 0, count: 0,
  }));
  for (const [row, source] of sourceRows.entries()) {
    const id = grouping.ids[source];
    const group = grouping.groupIds[source], boundStart = source * 4, matrixStart = source * 16;
    const original = grouping.matrices.subarray(matrixStart, matrixStart + 16);
    const originalBound = grouping.bounds.subarray(boundStart, boundStart + 4);
    const xyz = config.layout === 'h29-authored' ? Array.from(original.subarray(12, 15)) :
      placement(id, ranks[source] < Math.round(count * config.visibility), config);
    if (!original.every(Number.isFinite) || !originalBound.every(Number.isFinite) || originalBound[3] < 0) {
      throw new Error('Invalid grouping transform or sphere');
    }
    ids[row] = id;
    groupByRow[row] = group;
    groups[group].count++;
    matrices.set(original, row * 16);
    matrices.set(xyz, row * 16 + 12);
    bounds.set(xyz.map((value, axis) => value + originalBound[axis] - original[12 + axis]).concat(originalBound[3]), row * 4);
  }
  let start = 0;
  for (const group of groups) {
    group.start = start;
    start += group.count;
  }
  const moving = config.motion === 'moving' || config.motion === 'churn';
  const world = { ids, bounds, matrices, groups, groupByRow, live, provenance: grouping.provenance, authored: grouping.authored };
  const span = moving ? Math.max(1, count / 100 | 0) : 0;
  world.base = { bounds: bounds.slice(0, span * 4), matrices: matrices.slice(0, span * 16) };
  world.span = span;
  world.chunks = makeChunks(world, moving ? 2 : 0);
  return world;
}

export function applyFrame(world, config, step) {
  const time = Math.max(0, step);
  if (config.layout === 'h29-authored') {
    const bounds = calibratedFrame(world.authored, {
      visibility: config.visibility, aspect: config.aspect, motion: config.motion === 'fly' ? 'pan' : config.motion,
      tick: time, frames: config.frames ?? 48,
    }, config.calibration.scale);
    return orthographicFrame(bounds);
  }
  for (let row = 0; row < world.span; row++) {
    const dx = Math.sin(time * .21 + row % 19) * 1.75;
    const dz = Math.cos(time * .14 + row % 23) * 1.25;
    world.bounds[row * 4] = world.base.bounds[row * 4] + dx;
    world.bounds[row * 4 + 2] = world.base.bounds[row * 4 + 2] + dz;
    world.matrices[row * 16 + 12] = world.base.matrices[row * 16 + 12] + dx;
    world.matrices[row * 16 + 14] = world.base.matrices[row * 16 + 14] + dz;
    world.live[row] = config.motion === 'churn' && (row + time) % 4 === 0 ? 0 : 1;
  }
  let eye = [0, 0, 0], yaw = 0;
  if (config.motion === 'fly') {
    eye = [Math.sin(time * .09) * 3, Math.sin(time * .03), Math.sin(time * .04) * 4];
    yaw = Math.sin(time * .06) * .07;
  } else if (config.motion === 'teleport') {
    const side = Math.floor(time / 7) % 3;
    eye = side === 1 ? [-30, 2, 12] : side === 2 ? [35, -1, 22] : [0, 0, 0];
    yaw = side === 1 ? .4 : side === 2 ? -.38 : 0;

  }
  return cameraFrame({ eye, yaw, aspect: config.aspect, tanY: config.tanY });
}

export function proxyGeometry(id) {
  const x = .22 + (id % 7) * .012;
  const z = .21 + (id % 5) * .013;
  const y = .28;
  return {
    positions: Float32Array.of(-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z,
      -x, -y, z, x, -y, z, x, y, z, -x, y, z),
    indices: Uint32Array.of(0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3,
      1, 2, 6, 1, 6, 5, 3, 7, 6, 3, 6, 2, 0, 1, 5, 0, 5, 4),
  };
}

export function materialColor(id) {
  return [.14 + rand(id + 19) * .68, .14 + rand(id + 71) * .68, .14 + rand(id + 131) * .68, 1];
}
