export const groupingVersion = 'h29-grouping/v1';
export const owlSource = Object.freeze({
  asset: 'copper-owl',
  source: 'examples/asset-game/public/assets/studio-owl.json',
  sha256: 'af262c8b2e6ad0509de5bebaba8ae6e39493d82239dcd2d976239958c70a0508',
  h27: 'W3 dense-owl-1000 / dense-owl-5000',
  h27Artifacts: 'research/h27/results/pilot-SGZuXY',
  pivot: Object.freeze([0, 7.5, 0]),
  extents: Object.freeze([13, 16, 7]),
  height: 16,
});
export const defaultSeed = 417;
const spacing = 1.65;
const tileSize = 8;
const maxActors = 100_000;
const maxGroups = 200_000;
const normalize32 = n => (n >>> 0) / 2 ** 32;

function entropy(seed, id) {
  let bits = Math.imul((id + 1) ^ seed, 0x85ebca6b);
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b);
  return (bits ^ (bits >>> 16)) >>> 0;
}

export function geometryVariant(id) {
  if (!Number.isInteger(id) || id < 0 || id >= maxActors) throw new RangeError('Geometry ID out of range');
  const scaleX = 1 + id / 500_000;
  const scaleZ = 1 + id % 17 / 160;
  const radius = Math.hypot(13 * scaleX, 16, 7 * scaleZ) / (2 * owlSource.height);
  return { scaleX, scaleZ, radius };
}
export function materialVariant(id) {
  if (!Number.isInteger(id) || id < 0 || id >= maxGroups) throw new RangeError('Material ID out of range');
  if (id === 0) return { tint: [1, 1, 1], alphaMode: 'opaque', depthTest: true, depthWrite: true };
  const n = entropy(0x5fed, id);
  const component = shift => .72 + .28 * ((n >>> shift) & 255) / 255;
  return { tint: [component(0), component(8), component(16)], alphaMode: 'opaque', depthTest: true, depthWrite: true };
}

export function createGrouping({ count, geometryCount = 1, materialCount = 1, seed = defaultSeed, layout = 'layered-grid' }) {
  if (![count, geometryCount, materialCount].every(Number.isSafeInteger) ||
      count < 1 || count > maxActors || geometryCount < 1 || geometryCount > count || materialCount < 1 ||
      geometryCount * materialCount > maxGroups || !Number.isInteger(seed) ||
      !['w3-grid', 'layered-grid', 'clustered-grid'].includes(layout)) {
    throw new RangeError('Invalid H29 grouping workload');
  }
  const groupCount = geometryCount * materialCount;
  const columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns);
  const groupOffsets = new Uint32Array(groupCount + 1);
  const idsByRow = new Uint32Array(count), rowById = new Uint32Array(count);
  const groupByRow = new Uint32Array(count), zoneByRow = new Uint32Array(count);
  const matrices = new Float32Array(count * 16), bounds = new Float32Array(count * 4);
  const restYaw = new Float32Array(count), restScale = new Float32Array(count);
  const tilesX = Math.ceil(columns / tileSize);
  const groupId = id => (id % geometryCount) * materialCount + (Math.floor(id / geometryCount) % materialCount);
  for (let id = 0; id < count; id++) groupOffsets[groupId(id) + 1]++;
  for (let i = 1; i < groupOffsets.length; i++) groupOffsets[i] += groupOffsets[i - 1];
  const nextRow = groupOffsets.slice(0, -1);
  const geometries = Array.from({ length: geometryCount }, (_, id) => geometryVariant(id));
  const materials = Array.from({ length: materialCount }, (_, id) => materialVariant(id));
  let halfWidth = 0, halfHeight = 0;
  for (let id = 0; id < count; id++) {
    const group = groupId(id), row = nextRow[group]++;
    const col = id % columns, line = Math.floor(id / columns);
    const tileX = Math.floor(col / tileSize), tileY = Math.floor(line / tileSize);
    const noise = entropy(seed, id);
    const w3 = layout === 'w3-grid';
    let x = (col - (columns - 1) / 2) * spacing;
    let y = ((rows - 1) / 2 - line) * spacing;
    const z = w3 ? 0 : (noise % 9 - 4) * .75;
    if (layout === 'clustered-grid') {
      x = x * .76 + (tileX - (tilesX - 1) / 2) * 3.2;
      y = y * .76 - (tileY - (Math.ceil(rows / tileSize) - 1) / 2) * 3.2;
    }
    const yaw = w3 ? 0 : (normalize32(noise) - .5) * .8;
    const scale = w3 ? 1 : .9 + normalize32(entropy(seed + 173, id)) * .2;
    const radius = geometries[id % geometryCount].radius * scale + .0005;
    idsByRow[row] = id;
    rowById[id] = row;
    groupByRow[row] = group;
    zoneByRow[row] = tileX + tilesX * tileY;
    bounds.set([x, y, z, radius], row * 4);
    restYaw[row] = yaw;
    restScale[row] = scale;
    writeTransform(matrices, row, x, y, z, yaw, scale);
    halfWidth = Math.max(halfWidth, Math.abs(x) + radius);
    halfHeight = Math.max(halfHeight, Math.abs(y) + radius);
  }
  return { version: groupingVersion, seed, count, geometryCount, materialCount, groupCount, layout, columns, rows,
    groupOffsets, idsByRow, rowById, groupByRow, zoneByRow, matrices, bounds, restYaw, restScale,
    geometries, materials, halfWidth, halfHeight };
}

function writeTransform(matrices, row, x, y, z, yaw, scale) {
  const c = Math.cos(yaw) * scale, s = Math.sin(yaw) * scale;
  matrices.set([c, 0, -s, 0, 0, scale, 0, 0, s, 0, c, 0, x, y, z, 1], row * 16);
}

/** Change only the selected consecutive immutable IDs, wrapping per frame. */
export function updateTransforms(data, target, tick, fraction) {
  if (!Number.isSafeInteger(tick) || tick < 0 || !Number.isFinite(fraction) || fraction < 0 || fraction > 1 ||
      target.length !== data.matrices.length) throw new RangeError('Invalid transform replay');
  const count = Math.round(data.count * fraction);
  const from = tick * Math.max(1, count) % data.count;
  const changedRows = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const row = data.rowById[(from + i) % data.count], point = row * 4;
    const sway = Math.sin((tick + row % 7) * .19) * .14;
    writeTransform(target, row, data.bounds[point], data.bounds[point + 1], data.bounds[point + 2],
      data.restYaw[row] + sway, data.restScale[row]);
    changedRows[i] = row;
  }
  return changedRows;
}

/** Orthographic camera looking along +Z, with WebGPU near/far [0,1] clip depth. */
export function cameraFrame(data, { visibility = .25, aspect = 1.6, motion = 'pan', tick = 0, frames = 48 } = {}) {
  if (!(visibility > 0 && visibility <= 1 && aspect > 0 && frames > 0)) throw new RangeError('Invalid camera input');
  const halfHeight = Math.max(data.halfHeight, data.halfWidth / aspect) * Math.sqrt(visibility);
  const halfWidth = halfHeight * aspect;
  const phase = tick / frames;
  const centerX = motion === 'pan' ? Math.sin(2 * Math.PI * phase) * data.halfWidth * .38 :
    motion === 'teleport' ? (phase < .5 ? -.55 : .55) * data.halfWidth : 0;
  const centerY = 0, near = -16, far = 16;
  const viewProjection = new Float32Array([1 / halfWidth, 0, 0, 0, 0, 1 / halfHeight, 0, 0,
    0, 0, 1 / (far - near), 0, -centerX / halfWidth, -centerY / halfHeight, -near / (far - near), 1]);
  return { centerX, centerY, left: centerX - halfWidth, right: centerX + halfWidth,
    bottom: centerY - halfHeight, top: centerY + halfHeight, near, far, viewProjection };
}

export function sphereIntersects(bounds, row, camera) {
  const [x, y, z, radius] = bounds.subarray(row * 4, row * 4 + 4);
  return x + radius >= camera.left && x - radius <= camera.right &&
    y + radius >= camera.bottom && y - radius <= camera.top &&
    z + radius >= camera.near && z - radius <= camera.far;
}

