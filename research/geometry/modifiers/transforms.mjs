import { bounds, volume } from '../csg/sets.mjs';

export const isModifier = (op) => ['mirror', 'linearArray', 'circularArray'].includes(op?.kind);

// Charge expanded syntax, not just unique source nodes. The implementation
// samples each input once, even if copies coincide or are later subtracted.
export function expandedSize(operations, checkLimit) {
  let total = 0,
    active = false;
  function count(op, path, multiplicity) {
    total += multiplicity;
    checkLimit(total, 32, path, 'ExpansionLimit');
    if (isModifier(op)) {
      active = true;
      count(op.input, path + '/input', multiplicity * (op.count ?? 1));
    } else if (op.kind === 'csg') {
      count(op.left, path + '/left', multiplicity);
      count(op.right, path + '/right', multiplicity);
    }
  }
  operations.forEach((op, i) => count(op, '/operations/' + i, 1));
  return active ? total : undefined;
}

function transform(op, i) {
  if (op.kind === 'mirror') {
    const axis = 'xyz'.indexOf(op.axis);
    const flip = (p) => p.map((x, j) => (j === axis ? 2 * op.at - x : x));
    return { forward: flip, inverse: flip };
  }
  if (op.kind === 'linearArray') {
    const translate = (p, k) => p.map((x, j) => x + k * op.step[j]);
    return { forward: (p) => translate(p, i), inverse: (p) => translate(p, -i) };
  }
  // Fixed point inverse rotation, nearest centre with ties toward +infinity.
  // Rounding cos/sin also makes the cardinal directions exact permutations.
  const axis = 'xyz'.indexOf(op.axis),
    u = (axis + 1) % 3,
    v = (axis + 2) % 3;
  const angle = (2 * Math.PI * i) / op.count,
    scale = 1e9;
  const c = Math.round(Math.cos(angle) * scale),
    s = Math.round(Math.sin(angle) * scale);
  const cx = op.center[u],
    cy = op.center[v];
  const factor = scale / (c * c + s * s);
  return {
    forward(p) {
      const q = p.slice(),
        x = p[u] - cx,
        y = p[v] - cy;
      q[u] = cx + (x * c - y * s) * factor;
      q[v] = cy + (x * s + y * c) * factor;
      return q;
    },
    inverse(p) {
      const q = p.slice(),
        x = p[u] - cx,
        y = p[v] - cy;
      q[u] = cx + Math.floor((x * c + y * s + scale / 2) / scale);
      q[v] = cy + Math.floor((-x * s + y * c + scale / 2) / scale);
      return q;
    },
  };
}

// Transform the full half-cell extent, not just the corner centres.
function envelope(box, forward) {
  if (!box) return null;
  const corners = Array.from({ length: 8 }, (_, mask) =>
    forward(box.min.map((x, j) => (mask & (1 << j) ? box.max[j] + 0.5 : x - 0.5))),
  );
  // Canonicalise Math.ceil(-0.5) so a double mirror preserves V1 bytes.
  const min = box.min.map((_, j) => Math.ceil(Math.min(...corners.map((p) => p[j])) - 1e-8) + 0);
  const max = box.max.map((_, j) => Math.floor(Math.max(...corners.map((p) => p[j])) + 1e-8));
  return { min, max };
}
export function planModifier(op, input, path, fail) {
  const copies = [];
  let box = null,
    candidates = 0,
    capacity = 0;
  for (let i = 0; i < (op.count ?? 1); i++) {
    const { forward, inverse } = transform(op, i);
    const extent = envelope(input.box, forward);
    if (extent && extent.min.some((x, j) => x < -256 || extent.max[j] > 256))
      fail(path, 'Bounds', 'Copy exceeds V1 coordinates', { copy: i, box: extent });
    candidates += volume(extent);
    // Axis permutations and integral translations preserve the source count.
    capacity +=
      op.kind === 'circularArray' && (4 * i) % op.count !== 0 ? volume(extent) : input.capacity;
    box = bounds('union', box, extent);
    copies.push({ extent, inverse });
  }
  return {
    input,
    copies,
    box,
    candidates,
    tests: candidates + input.capacity,
    capacity: Math.min(capacity, volume(box)),
  };
}

export function applyModifier(step, source, fail) {
  const output = new Map(),
    counts = [];
  let overlaps = 0;
  for (const [index, { extent, inverse }] of step.copies.entries()) {
    let hits = 0;
    if (source.size) {
      const { min, max } = extent;
      for (let x = min[0]; x <= max[0]; x++)
        for (let y = min[1]; y <= max[1]; y++)
          for (let z = min[2]; z <= max[2]; z++) {
            const point = [x, y, z],
              cell = source.get(inverse(point).join(','));
            if (!cell) continue;
            const key = point.join(',');
            if (output.has(key)) overlaps++;
            output.set(key, { point, color: cell.color });
            hits++;
          }
      if (!hits)
        fail(step.path, 'EmptyCopy', 'Nonempty input disappeared under rotation', { copy: index });
    }
    counts.push(hits);
  }
  return {
    output,
    report: {
      path: step.path,
      kind: step.op.kind,
      source: source.size,
      counts,
      overlaps,
      voxels: output.size,
    },
  };
}
