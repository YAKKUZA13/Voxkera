export const visibilityContract = 'h25-world-sphere/frustum-v1';
export const epsilon = 0.001;
const axisRow = (n, eye, scale = 1) => [
  n[0] * scale, n[1] * scale, n[2] * scale,
  -(n[0] * eye[0] + n[1] * eye[1] + n[2] * eye[2]) * scale,
];
const combine = (a, b, sign) => a.map((value, i) => value + sign * b[i]);

export function cameraFrame({ eye, yaw = 0, near = .25, far = 256, tanY = .58, aspect = 16 / 9 }) {
  if (!(near > 0) || !(far > near) || !(tanY > 0) || !(aspect > 0)) throw new RangeError('Invalid projection');
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const x = axisRow([cos, 0, -sin], eye, 1 / (tanY * aspect));
  const y = axisRow([0, 1, 0], eye, 1 / tanY);
  const w = axisRow([sin, 0, cos], eye);
  const z = w.map(value => value * far / (far - near));
  z[3] -= near * far / (far - near);
  const rows = [x, y, z, w];
  const clip = [combine(w, x, 1), combine(w, x, -1), combine(w, y, 1), combine(w, y, -1), z, combine(w, z, -1)];
  const matrix = Float32Array.from(x.flatMap((_, column) => rows.map(row => row[column])));
  const planes = Float32Array.from(clip.flatMap(plane => {
    const length = Math.hypot(plane[0], plane[1], plane[2]);
    return plane.map(value => value / length);
  }));
  return { eye, yaw, near, far, tanY, aspect, matrix, planes };
}

export function orthographicFrame(ortho) {
  const { left, right, bottom, top, near, far } = ortho;
  const planes = Float32Array.of(1, 0, 0, -left, -1, 0, 0, right, 0, 1, 0, -bottom,
    0, -1, 0, top, 0, 0, 1, -near, 0, 0, -1, far);
  return { ortho, matrix: ortho.viewProjection, planes };
}

const add = (a, b) => a.map((value, i) => value + b[i]);
const subtract = (a, b) => a.map((value, i) => value - b[i]);
const scale = (a, s) => a.map(value => value * s);
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// Independent geometric construction from the eight camera-volume vertices.
// Rectangular cone plane orientation is checked against an interior point.
export function referencePlanes({ eye, yaw, near, far, tanY, aspect, ortho }) {
  if (ortho) return [
    { point: [ortho.left, 0, 0], normal: [1, 0, 0] },
    { point: [ortho.right, 0, 0], normal: [-1, 0, 0] },
    { point: [0, ortho.bottom, 0], normal: [0, 1, 0] },
    { point: [0, ortho.top, 0], normal: [0, -1, 0] },
    { point: [0, 0, ortho.near], normal: [0, 0, 1] },
    { point: [0, 0, ortho.far], normal: [0, 0, -1] },
  ];
  const forward = [Math.sin(yaw), 0, Math.cos(yaw)];
  const right = cross([0, 1, 0], forward);
  const vertex = (distance, horizontal, vertical) => {
    const center = add(eye, scale(forward, distance));
    return add(add(center, scale(right, horizontal * distance * tanY * aspect)),
      [0, vertical * distance * tanY, 0]);
  };
  const corners = [near, far].flatMap(distance => [
    vertex(distance, -1, -1), vertex(distance, 1, -1), vertex(distance, 1, 1), vertex(distance, -1, 1),
  ]);
  const interior = add(eye, scale(forward, (near + far) / 2));
  return [[0, 3, 7], [1, 5, 6], [0, 4, 5], [3, 2, 6], [0, 1, 2], [4, 6, 5]].map(([i, j, k]) => {
    const point = corners[i];
    const raw = cross(subtract(corners[j], point), subtract(corners[k], point));
    const normal = scale(raw, (dot(raw, subtract(interior, point)) > 0 ? 1 : -1) / Math.hypot(...raw));
    return { point, normal };
  });
}

export function oracleRows(world, camera) {
  const planes = referencePlanes(camera);
  const expected = [];
  for (let row = 0; row < world.ids.length; row++) {
    if (!world.live[row]) continue;
    const i = row * 4;
    const center = Array.from(world.bounds.subarray(i, i + 3));
    const radius = world.bounds[i + 3];
    if (planes.every(({ point, normal }) => dot(normal, subtract(center, point)) + radius >= -1e-10)) expected.push(row);
  }
  return expected;
}

function sphereInside(bounds, offset, planes) {
  const x = bounds[offset], y = bounds[offset + 1], z = bounds[offset + 2], radius = bounds[offset + 3];
  for (let plane = 0; plane < 24; plane += 4) {
    if (planes[plane] * x + planes[plane + 1] * y + planes[plane + 2] * z + planes[plane + 3] < -radius - epsilon) return false;
  }
  return true;
}

function boxInside(box, planes) {
  for (let p = 0; p < planes.length; p += 4) {
    const nx = planes[p], ny = planes[p + 1], nz = planes[p + 2];
    if (nx * box[nx < 0 ? 0 : 3] + ny * box[ny < 0 ? 1 : 4] + nz * box[nz < 0 ? 2 : 5] + planes[p + 3] < -epsilon) return false;
  }
  return true;
}

export function makeChunks(world, margin = 0, chunkSize = 128) {
  return world.groups.map(group => {
    const result = [];
    for (let start = group.start; start < group.start + group.count; start += chunkSize) {
      const end = Math.min(start + chunkSize, group.start + group.count);
      const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      for (let row = start; row < end; row++) {
        const radius = world.bounds[row * 4 + 3] + margin;
        for (let axis = 0; axis < 3; axis++) {
          const center = world.bounds[row * 4 + axis];
          box[axis] = Math.min(box[axis], center - radius);
          box[axis + 3] = Math.max(box[axis + 3], center + radius);
        }
      }
      result.push({ start, end, box });
    }
    return result;
  });
}

export function createCpuCull(world, chunks = makeChunks(world)) {
  const indices = new Uint32Array(world.ids.length);
  const counts = new Uint32Array(world.groups.length);
  return planes => {
    let tested = 0, skipped = 0;
    for (const [groupIndex, group] of world.groups.entries()) {
      let count = 0;
      for (const chunk of chunks[groupIndex]) {
        if (!boxInside(chunk.box, planes)) {
          skipped += chunk.end - chunk.start;
          continue;
        }
        for (let row = chunk.start; row < chunk.end; row++) {
          if (!world.live[row]) continue;
          tested++;
          if (sphereInside(world.bounds, row * 4, planes)) indices[group.start + count++] = row;
        }
      }
      counts[groupIndex] = count;
    }
    return { counts, indices, tested, skipped };
  };
}

export function visibilityProof(world, candidate, goal, capacities = world.groups.map(group => group.count)) {
  const actual = new Set(), problems = [], firstExtra = [], firstMissing = [];
  const expected = new Set(goal);
  for (const [groupId, group] of world.groups.entries()) {
    const count = candidate.counts[groupId];
    if (!Number.isInteger(count) || count < 0 || count > capacities[groupId]) {
      problems.push({ groupId, count, reason: 'capacity' });
      continue;
    }
    for (let index = 0; index < count; index++) {
      const row = candidate.indices[group.start + index];
      if (row < group.start || row >= group.start + group.count || !world.live[row] || actual.has(row)) {
        if (problems.length < 20) problems.push({ groupId, row, reason: 'row/id/liveness' });
        continue;
      }
      actual.add(row);
    }
  }
  let missing = 0, extra = 0;
  for (const row of expected) if (!actual.has(row)) {
    if (firstMissing.length < 16) firstMissing.push(world.ids[row]);
    missing++;
  }
  for (const row of actual) if (!expected.has(row)) {
    if (firstExtra.length < 16) firstExtra.push(world.ids[row]);
    extra++;
  }
  return { passed: missing === 0 && problems.length === 0, expected: expected.size, actual: actual.size,
    missing, extra, firstExtra, firstMissing, problems, ids: Array.from(actual, row => world.ids[row]).sort((a, b) => a - b) };
}

export function generationLatch() {
  let epoch = 0, terminal = false;
  return {
    next() {
      if (terminal) throw new Error('Visibility generation closed');
      return ++epoch;
    },
    current(token) { return !terminal && token === epoch; },
    close() { terminal = true; },
  };
}
