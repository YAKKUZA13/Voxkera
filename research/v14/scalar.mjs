const corners = [0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1];

export function heightfield(side, seed, heights) {
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      let bits = Math.imul((x >>> 2) + seed, 0x85ebca6b) ^ Math.imul((z >>> 2) + seed, 0xc2b2ae35);
      bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
      heights[x + side * z] = 1 + ((bits ^ (bits >>> 15)) >>> 0) % 4;
    }
  }
}

export function exposure(side, heights, masks) {
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const offset = x + side * z;
      const top = heights[offset];
      masks[offset] = Number(x === 0 || top > heights[offset - 1])
        | (Number(x === side - 1 || top > heights[offset + 1]) << 1)
        | (Number(z === 0 || top > heights[offset - side]) << 2)
        | (Number(z === side - 1 || top > heights[offset + side]) << 3);
    }
  }
}

export function geometry(side, heights, masks, vertices) {
  let position = 0;
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const offset = x + side * z, top = heights[offset], attributes = 2 << 4 | masks[offset];
      for (let corner = 0; corner < corners.length; corner += 2) {
        vertices[position++] = x + corners[corner];
        vertices[position++] = top;
        vertices[position++] = z + corners[corner + 1];
        vertices[position++] = attributes;
      }
    }
  }
}

export function allocate(side) {
  return { heights: new Uint32Array(side * side), masks: new Uint32Array(side * side), vertices: new Uint32Array(side * side * 24) };
}

export function fill(side, seed, { heights, masks, vertices }) {
  const start = performance.now();
  heightfield(side, seed, heights);
  const builtHeight = performance.now();
  exposure(side, heights, masks);
  const builtMask = performance.now();
  geometry(side, heights, masks, vertices);
  const builtGeometry = performance.now();
  return { heightMs: builtHeight - start, maskMs: builtMask - builtHeight, geometryMs: builtGeometry - builtMask };
}

export function verifyRaster(side, { heights, masks }, pixels, width, height) {
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const x = Math.floor((column + .5) * side / width), z = Math.floor((row + .5) * side / height);
      const tile = x + side * z, pixel = 4 * (column + width * row);
      if (pixels[pixel] !== 79 + 6 * heights[tile] || pixels[pixel + 1] !== 115 - 3 * masks[tile]
        || pixels[pixel + 2] !== 86 || pixels[pixel + 3] !== 255) {
        throw new Error(`Raster mismatch at ${column},${row} for terrain tile ${x},${z}: ${pixels.slice(pixel, pixel + 4)}`);
      }
    }
  }
}

export async function digest(view) {
  const hash = await crypto.subtle.digest('SHA-256', view);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
