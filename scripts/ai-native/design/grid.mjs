// Paint each rigid part in its own lattice. Resolve overlaps before splitting
// the result into batches, preserving the last paint at every cell.
const row = 1024,
  plane = row * row;
const key = (x, y, z) => x + row * y + plane * z;
export const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
export function grid(counter) {
  const cells = new Map();
  function dot(x, y, z, color) {
    if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > 256)
      throw new Error('Point outside character grid');
    const k = key(x, y, z);
    if (!cells.has(k) && ++counter.used > counter.max)
      throw new Error(
        'Voxel budget exceeded while painting ' +
          counter.part +
          '. Reduce thickness or profile volume.',
      );
    cells.set(k, { x, y, z, color });
  }
  function ball([x, y, z], rx, ry, rz, color) {
    for (let a = -rx; a <= rx; a++)
      for (let b = -ry; b <= ry; b++)
        for (let c = -rz; c <= rz; c++) {
          if ((a / (rx || 1)) ** 2 + (b / (ry || 1)) ** 2 + (c / (rz || 1)) ** 2 <= 1.001)
            dot(x + a, y + b, z + c, color);
        }
  }
  // A 6-connected centreline also bridges diagonal single-cell tips.
  function stroke(a, b, r1, r2, color, detail) {
    const n = Math.max(1, ...a.map((v, i) => Math.abs(b[i] - v)));
    let last = a.slice();
    for (let i = 0; i <= n; i++) {
      const t = i / n,
        p = mix(a, b, t),
        r = Math.round(r1 + (r2 - r1) * t);
      for (let j = 0; j < 3; j++)
        if (last[j] !== p[j]) {
          last[j] = p[j];
          if (!cells.has(key(...last))) dot(...last, color);
        }
      ball(p, r, r, r, color);
      if (detail) detail(p, r, t);
    }
  }
  function boxes(band) {
    // Greedy runs along Z then X then Y keep thin front decoration cheap.
    const out = [];
    const sorted = [...cells.values()].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
    for (const { x, y, z, color } of sorted) {
      const matches = (a, b, c) => cells.get(key(a, b, c))?.color === color;
      if (!matches(x, y, z)) continue;
      let X = x,
        Y = y,
        Z = z;
      while (matches(x, y, Z + 1)) Z++;
      outer: while (true) {
        for (let c = z; c <= Z; c++) if (!matches(X + 1, y, c)) break outer;
        X++;
      }
      outer: while (!band || (Y + 1) % band !== 0) {
        for (let a = x; a <= X; a++)
          for (let c = z; c <= Z; c++) if (!matches(a, Y + 1, c)) break outer;
        Y++;
      }
      for (let a = x; a <= X; a++)
        for (let b = y; b <= Y; b++) for (let c = z; c <= Z; c++) cells.delete(key(a, b, c));
      out.push({ kind: 'box', min: [x, y, z], max: [X, Y, Z], color });
    }
    return out;
  }
  // Decorators inspect a stable copy before boxes() consumes the lattice.
  const snapshot = () => Array.from(cells.values(), (cell) => ({ ...cell }));
  return { dot, ball, stroke, boxes, snapshot };
}

// Split on the widest dimension. Gaps cost meshing cells even for thin pieces.
export function batches(shapes, limit) {
  if (shapes.length <= limit) return [shapes];
  const spans = [0, 1, 2].map(
    (i) => Math.max(...shapes.map((s) => s.max[i])) - Math.min(...shapes.map((s) => s.min[i])),
  );
  const axis = spans.indexOf(Math.max(...spans));
  const center = (s) => s.min[axis] + s.max[axis];
  shapes.sort((a, b) => center(a) - center(b));
  const n = Math.ceil(shapes.length / limit),
    split = Math.floor((shapes.length * Math.floor(n / 2)) / n);
  return [...batches(shapes.slice(0, split), limit), ...batches(shapes.slice(split), limit)];
}
