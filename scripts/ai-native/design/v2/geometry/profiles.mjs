// All profiles include (0,0,0). Draw in local integer coordinates before
// reflecting X so half-cell rounding is identical on left and right.
export function paint(r, dot) {
  const { thickness, accent } = r;
  function slab(x, y, color, depth = thickness) {
    for (let z = 0; z < depth; z++) dot(x, y, z - Math.floor(depth / 2), color);
  }
  switch (r.kind) {
    case 'scythe':
    case 'claw':
      return blade(r, slab);
    case 'pauldron': {
      // Vaulted cap with an overhanging lower rim and inset skirt.
      const { radius, rise } = r;
      for (let x = -radius; x <= radius; x++) {
        const arch = Math.sqrt(1 - (x / radius) ** 2);
        const top = Math.round(rise * arch);
        const lip = -Math.round((arch * rise) / 2);
        for (let y = lip; y <= top; y++) {
          const rim = y === lip || y === top;
          const depth = Math.max(
            1,
            Math.round(thickness * arch * (1 - (0.65 * Math.max(0, y)) / rise)),
          );
          slab(
            x,
            y,
            rim ? accent : y === lip + 1 ? 'shadow' : y >= top - 2 ? 'lip' : 'armor',
            depth + (rim ? 1 : 0),
          );
        }
      }
      break;
    }
    case 'armor': {
      // Lower plates sit one cell behind the overlapping lip of the plate above.
      for (let i = r.layers - 1; i >= 0; i--) {
        const w = r.halfWidth - i * r.taper;
        for (let x = -w; x <= w; x++) {
          const ridge = Math.round((r.bend * Math.abs(x)) / r.halfWidth);
          for (let h = 0; h <= r.step; h++) {
            const y = ridge - i * r.step - h;
            const edge = h === r.step;
            const color = edge ? accent : h === 1 && i ? 'shadow' : i % 2 ? 'armor' : 'steel';
            for (let z = 0; z < thickness + Number(edge); z++)
              dot(x, y, r.face === 'back' ? -z : z, color);
          }
        }
      }
      break;
    }
    case 'wing': {
      // Scalloped flight feathers meet a continuous rising leading edge.
      let previous = 0;
      for (let x = 0; x <= r.span; x++) {
        const t = x / r.span;
        const top = Math.round(r.rise * (2 * t - t * t));
        const phase = ((x * r.feathers) / r.span) % 1;
        const length = Math.round(r.drop * (0.4 + 0.6 * t) * phase);
        const bottom = Math.min(previous, top - length);
        for (let y = bottom; y <= top; y++)
          slab(x, y, y === top ? accent : y === bottom ? 'shadow' : 'armor');
        previous = top;
      }
      break;
    }
    case 'chain': {
      // Alternate the planes of hollow links, sharing the end cell.
      const a = r.radius;
      for (let i = 0; i < r.links; i++) {
        for (let y = -a; y <= a; y++)
          for (let u = -a; u <= a; u++) {
            const d = Math.hypot(u, y);
            if (d < a - thickness || d > a + 0.5) continue;
            const h = y - (2 * i + 1) * a;
            const color = u < 0 ? 'patina' : accent;
            if (i % 2) dot(0, h, u, color);
            else dot(u, h, 0, color);
          }
      }
      break;
    }
    case 'skull': {
      const a = r.radius;
      for (let y = -a - r.jaw; y <= a; y++) {
        const teeth = y <= -a;
        const w = teeth ? Math.floor(a * 0.55) : Math.round(a * Math.sqrt(1 - (y / a) ** 2));
        for (let x = -w; x <= w; x++) {
          const u = Math.abs(x);
          const eye = Math.hypot(u - a * 0.5, y) <= a * 0.32;
          const nose = y <= -2 && y >= -a * 0.75 && u <= (-y - 2) / 3;
          const recess = eye || nose || (teeth && u % 2 === 1);
          for (let z = 0; z <= (recess ? 0 : thickness); z++)
            dot(x, y, z, recess ? 'shadow' : accent);
        }
      }
    }
  }
}

function blade(r, slab) {
  const claw = r.kind === 'claw';
  const horizontal = r.axis === 'right' || r.axis === 'left';
  const direction = r.axis === 'left' || r.axis === 'down' ? -1 : 1;
  let previous = 0;
  for (let i = 0; i <= r.reach; i++) {
    const t = i / r.reach;
    const arc = 4 * t * (1 - t);
    const center = Math.round(claw ? r.bend * t ** 3 : r.sweep * t + r.bend * arc);
    const width = Math.round((r.width - 1) * (claw ? 1 - t : arc));
    const left = center - Math.floor(width / 2);
    const right = left + width;
    // Bridge steep steps in the preceding row, leaving a one-cell point.
    function column(h, u, color, depth) {
      if (horizontal) slab(h * direction, u, color, depth);
      else slab(u, h * direction, color, depth);
    }
    const step = Math.sign(center - previous);
    for (let u = previous; u !== center; u += step) column(i - 1, u + step, 'steel', 1);
    for (let u = left; u <= right; u++) {
      const edge = r.bend < 0 ? u === right : u === left;
      column(
        i,
        u,
        edge ? r.accent : u === right || u === left ? 'shadow' : 'steel',
        edge ? 1 : r.thickness,
      );
    }
    previous = center;
  }
}
