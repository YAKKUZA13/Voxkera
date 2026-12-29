import { section } from '../../sculpt.mjs';

// Keep the light, eyes and core at the author's values. V1 derives its metal
// swatches from these inputs without changing any cell or splitting a batch.
export function finish(palette, level) {
  function tint(hex, factor) {
    return hex.replace(/[0-9a-f]{2}/gi, (s) =>
      Math.min(255, Math.round(parseInt(s, 16) * factor))
        .toString(16)
        .padStart(2, '0'),
    );
  }
  if (level) {
    palette.trim = tint(palette.trim, 1 + 0.22 * level);
    palette.armor = tint(palette.armor, 1 + 0.13 * level);
    palette.shadow = tint(palette.shadow, 1 - 0.17 * level);
  }
}

// Use the highest reaching rigid branches, regardless of their names. Give
// rising tips a tapered outside edge and arms a peaked shoulder guard.
function targets(design) {
  const top = design.torso.at(-1)[0];
  const result = new Map();
  for (const { id, kind, pair, path, radius } of design.limbs) {
    const arm = kind === 'arm';
    const i = arm ? 1 : path.length - 1;
    const a = path[i - 1],
      b = path[i];
    if (kind === 'ribbon' || b[1] < top || b[1] <= a[1]) continue;
    const axis = arm ? 0 : 1;
    if (Math.abs(b[axis] - a[axis]) < 4) continue;
    for (const sign of pair ? [1, -1] : [1]) {
      const mirror = ([x, y, z]) => [sign * x, y, z];
      const part = 'limb_' + id + (sign === 1 ? '_a_' : '_b_') + i;
      result.set(part, { a: mirror(a), b: mirror(b), axis, radius });
    }
  }
  return result;
}

function crest(grid, { a, b, axis, radius }, level) {
  const arm = axis === 0;
  const direction = arm ? 1 : Math.sign(b[0]) || 1;
  // Start every run on a real cell. Keep tips, joint caps and the
  // opposite (negative space) edge intact, including earlier decorations.
  const boundary = new Map();
  for (const { x, y, z } of grid.snapshot()) {
    const p = [x, y, z];
    const t = (p[axis] - a[axis]) / (b[axis] - a[axis]);
    if (t <= 0.1 || t >= 0.93) continue;
    const depth = Math.abs(z - Math.round(a[2] + t * (b[2] - a[2])));
    if (depth > (arm ? radius - 1 : 0)) continue;
    const key = p[axis] + ',' + z;
    const prev = boundary.get(key);
    if (!prev || direction * (p[1 - axis] - prev.p[1 - axis]) > 0)
      boundary.set(key, { p, t, depth });
  }
  let added = 0;
  for (const { p, t, depth } of boundary.values()) {
    const taper = Math.min((t - 0.1) / 0.34, (0.93 - t) / 0.49);
    const width = Math.round((arm ? 4 : 3) * level * taper) - depth;
    for (let i = 1; i <= width; i++) {
      p[1 - axis] += direction;
      grid.dot(...p, i === width ? 'edge' : i === 1 ? 'patina' : 'steel');
      added++;
    }
  }
  return added;
}

function cuirass({ grid, design }, { surface, ornament }) {
  const { torso, coreY } = design;
  const bottom = torso[0][0],
    top = torso.at(-1)[0];
  const guard = 1 + Math.min(5, Math.floor(section(torso, coreY)[1] * 0.52));
  const front = new Map();
  for (const cell of grid.snapshot()) {
    const key = cell.x + ',' + cell.y;
    if (!front.has(key) || cell.z > front.get(key).z) front.set(key, cell);
  }
  let raised = 0,
    inlaid = 0;
  for (const { x, y, z, color } of front.values()) {
    if (y < bottom || y >= top || Math.abs(y - coreY) <= guard) continue;
    const [, w, d] = section(torso, y);
    const u = Math.abs(x);
    // Skip projecting library shapes in front of the original shell.
    if (u >= w || z > Math.round(d * (1 - 0.52 * (u / w) ** 2)) + 1) continue;
    if (surface && y > coreY && u > 0) {
      const row = y - coreY - guard - 1 - Math.floor(u / 2);
      if (row < 0 || row >= 6 * surface || row % 6 >= 4) continue;
      const lift = surface + (row % 6 === 0 ? 1 : 0);
      for (let i = 1; i <= lift; i++) {
        grid.dot(x, y, z + i, row % 6 === 0 ? 'edge' : 'lip');
        raised++;
      }
    }
    if (ornament && y < coreY) {
      const dy = y - bottom - 6;
      const ring = u + Math.abs(dy);
      const band = dy - Math.floor((u - 3) / 2);
      const ink =
        ring < 2
          ? 'light'
          : ring === 2
            ? 'shadow'
            : ring === 3
              ? 'edge'
              : ornament === 2 && u >= 4 && Math.abs(band) <= 1
                ? band === 0
                  ? 'trim'
                  : 'shadow'
                : null;
      if (ink && color !== ink) {
        grid.dot(x, y, z, ink);
        inlaid++;
      }
    }
  }
  return { raised, inlaid };
}

export function painter(design, levels, changes) {
  const branches = targets(design);
  return (ctx) => {
    const { id, grid } = ctx;
    if (levels.silhouette && branches.has(id))
      changes.silhouette[id] = crest(grid, branches.get(id), levels.silhouette);
    if (id === 'torso' && (levels.surface || levels.ornament))
      Object.assign(changes, cuirass(ctx, levels));
  };
}
