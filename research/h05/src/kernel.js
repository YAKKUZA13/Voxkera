export const seed = 42;
export const fields = 4;
export const dt = 1 / 64;
export const dvx = 1 / 256;
export const dvy = -1 / 128;
export const tiles = 8;

export function makeLayouts(buffer, count) {
  const data = (offset, length) => new Float64Array(buffer, offset * 8, length);
  return {
    aos: {
      stride: fields,
      x: data(0, fields * count), y: data(1, fields * count - 1),
      vx: data(2, fields * count - 2), vy: data(3, fields * count - 3),
    },
    soa: {
      stride: 1,
      x: data(0, count), y: data(count, count),
      vx: data(2 * count, count), vy: data(3 * count, count),
    },
  };
}

export function updateLayout({ stride, x, y, vx, vy }, order, { lo, hi, steps, operation }) {
  if (operation === 'field') {
    for (let pass = 0; pass < steps; pass++) {
      for (let lane = lo; lane < hi; lane++) {
        const i = (order ? order[lane] : lane) * stride;
        x[i] += dt;
      }
    }
  } else if (operation === 'particle') {
    for (let pass = 0; pass < steps; pass++) {
      for (let lane = lo; lane < hi; lane++) {
        const i = (order ? order[lane] : lane) * stride;
        x[i] += vx[i] * dt;
        y[i] += vy[i] * dt;
      }
    }
  } else {
    for (let pass = 0; pass < steps; pass++) {
      for (let lane = lo; lane < hi; lane++) {
        const i = (order ? order[lane] : lane) * stride;
        x[i] += vx[i] * dt;
        y[i] += vy[i] * dt;
        vx[i] += dvx;
        vy[i] += dvy;
      }
    }
  }
}

export function increment(data, { lo, hi, stride, steps, atomic }) {
  if (atomic) {
    for (let pass = 0; pass < steps; pass++) {
      for (let i = lo; i < hi; i += stride) Atomics.add(data, i, 1);
    }
  } else {
    for (let pass = 0; pass < steps; pass++) {
      for (let i = lo; i < hi; i += stride) data[i] = (data[i] + 1) | 0;
    }
  }
}
