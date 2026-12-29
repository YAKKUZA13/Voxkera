// Source helpers only. Output is ordinary CharacterRecipeV1 data.
function requireForm(ok, message) {
  if (!ok) throw new RangeError(message);
}

function box(min, max, color) {
  requireForm(
    [...min, ...max].every((v) => v >= -256 && v <= 256),
    'Box outside model grid',
  );
  return { kind: 'box', min, max, color };
}

function stations(nodes, dimensions) {
  requireForm(
    Array.isArray(nodes) && nodes.length >= 2,
    'Use at least two stations',
  );
  for (const p of nodes) {
    requireForm(
      Array.isArray(p) &&
        p.length === dimensions &&
        p.every(Number.isInteger) &&
        p.slice(0, 3).every((v) => Math.abs(v) <= 256) &&
        p.slice(3).every((v) => v > 0 && v <= 513),
      'Expected integer grid positions and positive sizes',
    );
  }
}

function interpolate(a, b, i, n) {
  return a.map((x, j) => Math.round(x + ((b[j] - x) * i) / n));
}

// Sections [along, across, z, width, depth]. A flat cut at each corner
// leaves room for an optional bright front face and a narrow ridge.
export function loft(nodes, base, { axis = 'y', face, ridge } = {}) {
  stations(nodes, 5);
  requireForm(axis === 'x' || axis === 'y', 'Expected x or y axis');
  const dir = Math.sign(nodes[1][0] - nodes[0][0]);
  const layers = [[], [], [], []];
  function slab(layer, h, l, r, back, front, color) {
    const vec = (a, b, z) => (axis === 'y' ? [b, a, z] : [a, b, z]);
    const along = axis === 'y' ? 1 : 0;
    const prev = layers[layer].at(-1);
    const min = vec(h, l, back),
      max = vec(h, r, front);
    if (
      prev &&
      prev.color === color &&
      (dir > 0 ? prev.max : prev.min)[along] + dir === h &&
      min.every(
        (v, j) => j === along || (v === prev.min[j] && max[j] === prev.max[j]),
      )
    ) {
      (dir > 0 ? prev.max : prev.min)[along] = h;
    } else layers[layer].push(box(min, max, color));
  }
  for (let k = 1; k < nodes.length; k++) {
    const a = nodes[k - 1],
      b = nodes[k],
      n = (b[0] - a[0]) * dir;
    requireForm(
      n > 0,
      'Loft stations must increase or decrease strictly along the axis',
    );
    requireForm(
      Math.max(Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2])) <= n,
      'Steep turn. Split at the bend or use spine',
    );
    for (let i = k === 1 ? 0 : 1; i <= n; i++) {
      const [h, u, z, w, d] = interpolate(a, b, i, n);
      const l = u - Math.floor(w / 2),
        r = l + w - 1,
        back = z - Math.floor(d / 2),
        front = back + d - 1;
      const cut = Math.min(
        Math.floor((w - 1) / 2),
        Math.floor((d - 1) / 2),
        Math.ceil(Math.min(w, d) / 5),
      );
      slab(0, h, l, r, back + cut, front - cut, base);
      if (cut) slab(1, h, l + cut, r - cut, back, front, base);
      if (face && d > 1) slab(2, h, l + cut, r - cut, front, front, face);
      if (ridge && w >= 3) slab(3, h, u, u, front, front, ridge);
    }
  }
  return layers.flat();
}

// Stations [x,y,z,diameter]. Bridge diagonal steps to keep tips connected by faces.
export function spine(nodes, color) {
  stations(nodes, 4);
  const shapes = [];
  let last;
  for (let k = 1; k < nodes.length; k++) {
    const a = nodes[k - 1],
      b = nodes[k],
      n = Math.max(...a.slice(0, 3).map((v, j) => Math.abs(b[j] - v)));
    requireForm(n > 0, 'Coincident spine stations');
    for (let i = k === 1 ? 0 : 1; i <= n; i++) {
      const [x, y, z, d] = interpolate(a, b, i, n),
        p = [x, y, z];
      const min = p.map((v) => v - Math.floor(d / 2)),
        max = min.map((v) => v + d - 1);
      if (last) {
        const gap = p.map((_, j) =>
          Math.max(0, min[j] - last.max[j], last.min[j] - max[j]),
        );
        if (gap.reduce((a, b) => a + b) > 1) {
          const cursor = last.center.slice();
          for (const j of [0, 1, 2]) {
            if (cursor[j] === p[j]) continue;
            cursor[j] = p[j];
            if (cursor.some((v, j) => v < min[j] || v > max[j]))
              shapes.push(box([...cursor], [...cursor], color));
          }
        }
      }
      shapes.push(box(min, max, color));
      last = { min, max, center: p };
    }
  }
  return shapes;
}

export function mirrorX(shapes) {
  const reflect = ([x, y, z]) => [-x, y, z];
  return shapes.map((s) => {
    if (s.kind === 'ellipsoid')
      return { ...s, center: reflect(s.center), radii: [...s.radii] };
    requireForm(s.kind === 'box', 'Expected a box or ellipsoid');
    return box(
      [-s.max[0], s.min[1], s.min[2]],
      [-s.min[0], s.max[1], s.max[2]],
      s.color,
    );
  });
}

// Measure the union of voxel projections at rest. No image processing or scoring.
export function inspectForm(character, target) {
  requireForm(
    target &&
      Object.keys(target).every((k) => ['aspect', 'rows'].includes(k)) &&
      Array.isArray(target.rows) &&
      target.rows.length > 0,
    'Expected {aspect:[min,max],rows:[...]}',
  );
  const slices = new Map();
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  function visit(part) {
    for (const { x, y, z } of part.voxels) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
      if (!slices.has(y)) slices.set(y, new Set());
      slices.get(y).add(x);
    }
    part.children.forEach(visit);
  }
  visit(character.root);
  requireForm(slices.size, 'No voxels');
  const width = maxX - minX + 1,
    height = maxY - minY + 1,
    depth = maxZ - minZ + 1;
  const warnings = [];
  function compare(path, value, range) {
    requireForm(
      Array.isArray(range) &&
        range.length === 2 &&
        range.every(Number.isFinite) &&
        range[0] >= 0 &&
        range[1] >= range[0],
      'Invalid range for ' + path,
    );
    if (value < range[0] || value > range[1])
      warnings.push({ path, value, expected: range });
  }
  compare('aspect', width / height, target.aspect);
  const rows = target.rows.map((r, i) => {
    requireForm(
      r &&
        Number.isFinite(r.y) &&
        r.y >= 0 &&
        r.y <= 1 &&
        Object.keys(r).every((k) =>
          ['y', 'span', 'runs', 'fill'].includes(k),
        ) &&
        Object.keys(r).length > 1,
      'Expected y in [0,1] and span, runs or fill',
    );
    const xs = slices.get(minY + Math.round(r.y * (height - 1))) ?? new Set();
    const span = xs.size ? Math.max(...xs) - Math.min(...xs) + 1 : 0;
    const row = {
      y: r.y,
      span: span / height,
      runs: [...xs].filter((x) => !xs.has(x - 1)).length,
      fill: span ? xs.size / span : 0,
    };
    for (const key of ['span', 'runs', 'fill'])
      if (key in r) compare('rows[' + i + '].' + key, row[key], r[key]);
    return row;
  });
  return { width, height, depth, aspect: width / height, rows, warnings };
}
