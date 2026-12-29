import { mix } from './grid.mjs';

export function palette(colors) {
  const entries = [];
  function swatch(id, hex, factor, glow = 0) {
    const color = hex
      .slice(1)
      .match(/../g)
      .map((c) => +Math.min(1, (parseInt(c, 16) / 255) * factor).toFixed(4));
    entries.push({
      id,
      color,
      ...(glow ? { surface: { emissive: color, emissiveStrength: glow } } : {}),
    });
  }
  for (const [id, hex] of Object.entries(colors)) swatch(id, hex, 1, id === 'light' ? 0.8 : 0);
  for (const [id, source, f, g] of [
    ['lip', 'armor', 1.7, 0.15],
    ['edge', 'trim', 1.35, 0.22],
    ['patina', 'trim', 0.55],
    ['fold', 'cloth', 1.55],
    ['flare', 'light', 1.65, 1],
    ['steel', 'armor', 1.25],
  ])
    swatch(id, colors[source], f, g);
  return entries;
}

export function section(stations, y) {
  const i = stations.findIndex((p) => p[0] >= y);
  if (i === 0) return stations[0];
  const a = stations[i - 1],
    b = stations[i];
  return mix(a, b, (y - a[0]) / (b[0] - a[0]));
}

function shell(g, stations, paint) {
  for (let y = stations[0][0]; y <= stations.at(-1)[0]; y++) {
    const [, w, d] = section(stations, y);
    for (let x = -w; x <= w; x++) {
      const z = Math.round(d * (1 - 0.52 * (Math.abs(x) / w) ** 2));
      const [base, face, relief] = paint(x, y, w);
      for (let a = -z; a <= z; a++) g.dot(x, y, a, base);
      for (let a = z; a <= z + relief; a++) g.dot(x, y, a, face);
    }
  }
}
function diamond(g, [x, y, z], r) {
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++) {
      const dist = Math.abs(dx) + Math.abs(dy);
      if (dist > r) continue;
      const face = dist === r ? 'edge' : dist === r - 1 ? 'shadow' : dist <= 1 ? 'flare' : 'light';
      for (let k = 0; k <= Math.min(3, r - dist); k++)
        g.dot(x + dx, y + dy, z + k, k === 0 ? 'trim' : face);
      if (dist === r) g.dot(x + dx, y + dy, z, face);
    }
}
export function torso(g, d) {
  const bottom = d.torso[0][0],
    top = d.torso.at(-1)[0];
  shell(g, d.torso, (x, y, w) => {
    const a = Math.abs(x),
      rim = w - a;
    const band = (y - bottom - Math.floor(a * 0.55) + 7) % 8;
    if (y - bottom < 3) return ['patina', y === bottom + 1 ? 'edge' : 'trim', 1];
    if (rim <= 1) return ['shadow', rim ? 'patina' : 'trim', 0];
    if (a === 0 || band === 0) return ['armor', a ? 'trim' : 'edge', 1];
    return ['armor', band === 1 ? 'lip' : band === 7 ? 'shadow' : 'steel', 0];
  });
  const [, w, z] = section(d.torso, d.coreY),
    r = Math.min(5, Math.floor(w * 0.52));
  g.ball([0, d.coreY, z], r + 1, r + 1, 2, 'shadow');
  diamond(g, [0, d.coreY, z + 2], r);
  const neck = section(d.torso, top);
  g.ball([0, top, 0], Math.min(neck[1], 4), 3, 3, 'patina');
  return [0, d.coreY, z + 2];
}

export function robe(g, d) {
  const { hemY, width, depth, folds } = d.robe;
  const [top, w, z] = d.torso[0];
  const stations = [
    [hemY, width, depth],
    [top, w, z],
  ];
  shell(g, stations, (x, y, r) => {
    const a = Math.abs(x),
      h = y - hemY;
    const stripe = Math.round((a / r) * folds * 2);
    const hem = h === 1 || h === 4;
    const seam = a === Math.round(r * 0.29);
    const base = stripe % 4 === 0 ? 'shadow' : stripe % 4 === 1 ? 'fold' : 'cloth';
    if (hem || seam) return ['cloth', hem && seam ? 'edge' : 'trim', 1];
    if (a < r * 0.29) return ['cloth', a === 0 ? 'patina' : 'armor', 1];
    return [base, base, base === 'fold' ? 1 : 0];
  });
  for (let y = hemY + 9; y < top - 4; y += 11) {
    const [, w, h] = section(stations, y);
    if (w >= 9) diamond(g, [0, y, h + 1], 3);
  }
}

export function helmet(g, d) {
  const { radius: r, crown, halo } = d.helm;
  const base = d.torso.at(-1)[0],
    y = base + r;
  if (halo) {
    const z = -r - 3;
    g.stroke([0, base, 0], [0, y - halo, z], 1, 1, 'patina');
    const ring = (t) => [Math.round(halo * Math.sin(t)), y + Math.round(halo * Math.cos(t)), z];
    for (let i = 0; i < 32; i++) {
      const p = ring((Math.PI * i) / 16);
      g.stroke(p, ring((Math.PI * (i + 1)) / 16), 0, 0, i % 4 ? 'trim' : 'edge');
      if (i % 4 === 0) g.ball(p, 1, 1, 1, 'light');
    }
  }
  g.ball([0, y, 0], r, r + 1, r, 'armor');
  g.ball([0, y, 1], r - 1, r, r, 'shadow');
  for (const s of [-1, 1]) {
    const eye = Math.max(1, Math.floor(r * 0.4));
    g.stroke([s, y, r + 1], [s * eye, y + 1, r], 0, 0, 'light');
    g.stroke([s, y + 2, r], [s * (r - 1), y + 3, Math.floor(r * 0.5)], 1, 1, 'trim');
    g.stroke([s * (r - 1), y + 1, 2], [s * (r - 2), base, 4], 1, 1, 'steel');
    g.stroke([s * (r - 2), y - 1, Math.floor(r * 0.65)], [s, base, r - 1], 0, 0, 'edge');
    const b = [s * (r + 2), y + r, 0];
    g.stroke([s * (r - 2), y + 2, 0], b, 2, 1, 'patina');
    g.stroke(b, [s * (r + Math.ceil(crown * 0.48)), y + r + crown, -2], 1, 0, 'edge');
  }
  g.stroke([0, y + 1, r], [0, y + r + Math.floor(crown * 0.6), 1], 1, 0, 'trim');
  diamond(g, [0, y + Math.floor(r * 0.63), r], 2);
}

export function segment(g, a, b, r, R, kind, joint, last) {
  const isArm = kind === 'arm',
    blade = kind === 'blade',
    cloth = kind === 'ribbon';
  const detail = [];
  g.stroke(a, b, r, R, cloth ? 'cloth' : 'armor', ([x, y, z], w, t) => {
    if (w > 0) detail.push([x, y, z + w, t]);
  });
  for (const [x, y, z, t] of detail) {
    const band = (t > 0.24 && t < 0.33) || (t > 0.74 && t < 0.82);
    g.dot(x, y, z, band ? 'trim' : cloth ? 'fold' : blade ? 'edge' : 'lip');
  }
  if (joint && !cloth) {
    const size = Math.max(2, r + 1);
    g.ball(a, size, size, size, 'shadow');
    g.ball([a[0], a[1], a[2] + size - 1], size - 1, size - 1, 1, 'trim');
    g.ball([a[0], a[1], a[2] + size], size - 2, size - 2, 1, 'armor');
    g.dot(a[0], a[1], a[2] + size + 1, 'light');
  }
  if (last && isArm) {
    g.ball(b, R + 1, R + 1, R + 1, 'patina');
    g.ball([b[0], b[1], b[2] + R], R, R, 1, 'trim');
  }
}

// The handle crosses the wrist pivot. All offsets are relative to that grip.
export function weapon(g, hand, w, sign) {
  const [x, y, z] = hand,
    L = w.reach;
  const point = (h, u = 0) => [x + sign * (u + Math.round((w.lean * h) / L)), y + h, z];
  const end = point(L);
  g.stroke(point(-6), end, 1, 1, 'patina');
  for (const h of [-6, 4]) g.ball(point(h), 2, 1, 2, 'edge');
  if (w.kind === 'staff') {
    const center = point(L - 5);
    for (const s of [-1, 1]) {
      const p = point(L - 5, 5 * s);
      g.stroke(point(L - 10), p, 1, 1, 'trim');
      g.stroke(p, end, 1, 1, 'edge');
      g.stroke(p, point(L, 7 * s), 1, 0, 'trim');
    }
    diamond(g, center, 3);
  } else if (w.kind === 'axe') {
    for (const s of [-1, 1]) {
      const p = point(L - 5, 6 * s);
      g.stroke(point(L - 5), p, 2, 3, 'steel');
      g.stroke(p, point(L, 7 * s), 2, 0, 'edge');
      g.stroke(p, point(L - 11, 7 * s), 2, 0, 'edge');
    }
    diamond(
      g,
      point(L - 5, 0).map((c, i) => (i === 2 ? c + 2 : c)),
      2,
    );
  } else {
    const start = w.kind === 'sword' ? 6 : L - 9;
    if (w.kind === 'sword') g.stroke(point(5, -5), point(5, 5), 1, 1, 'trim');
    g.stroke(point(start), end, 3, 0, 'steel');
    g.stroke(point(start), end, 0, 0, 'edge');
    g.ball(
      point(start).map((v, i) => (i === 2 ? v + 3 : v)),
      1,
      1,
      1,
      'light',
    );
  }
}
