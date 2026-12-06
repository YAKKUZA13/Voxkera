import { colors } from '../../examples/terrain/src/world.ts';

export const unitContract = 'h32-voxel-unit-faces/le-v1';
export const VOXEL_MASK = (1 << 18) - 1;
const FACE_MASK = (1 << 10) - 1;
const MAX_SIDE = 64;
const aoFactors = [0.55, 0.72, 0.88, 1];
const faceTints = [0.6, 0.6, 0.38, 1, 0.6, 0.6];
const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
const diagonals = [[0, 1, 2, 0, 2, 3], [0, 1, 3, 1, 2, 3]];

export function voxelCount(side) {
  if (!Number.isInteger(side) || side < 1 || side > MAX_SIDE) throw new RangeError('Unsupported chunk side');
  return side ** 3;
}

export function worstFaceCount(side) {
  voxelCount(side);
  return 3 * side * side * (side + 1);
}

function ao(halo, front, du, dv) {
  const u = Number(halo[front + du] !== 0);
  const v = Number(halo[front + dv] !== 0);
  return u && v ? 0 : 3 - u - v - Number(halo[front + du + dv] !== 0);
}

export function classify(input, masks = new Uint32Array(2 * voxelCount(input.side))) {
  const { side, halo } = input;
  const pitch = side + 2;
  const plane = pitch * pitch;
  const strides = [1, pitch, plane];
  if (halo.length !== pitch ** 3 || masks.length !== 2 * side ** 3) throw new RangeError('Mismatched voxel ABI');
  let voxel = 0;
  for (let z = 1; z <= side; z++) {
    for (let y = 1; y <= side; y++) {
      let center = 1 + y * pitch + z * plane;
      for (let x = 1; x <= side; x++, voxel++, center++) {
        const material = halo[center];
        let low = 0;
        let high = 0;
        if (material) {
          for (let axis = 0; axis < 3; axis++) {
            const u = strides[(axis + 1) % 3];
            const v = strides[(axis + 2) % 3];
            for (let direction = 2 * axis; direction < 2 * axis + 2; direction++) {
              const front = center + (direction % 2 ? strides[axis] : -strides[axis]);
              if (halo[front]) continue;
              const packed = material | ao(halo, front, -u, -v) << 2 | ao(halo, front, u, -v) << 4 |
                ao(halo, front, u, v) << 6 | ao(halo, front, -u, v) << 8;
              if (direction < 3) low |= packed << (10 * direction);
              else high |= packed << (10 * (direction - 3));
            }
          }
        }
        masks[2 * voxel] = low;
        masks[2 * voxel + 1] = high;
      }
    }
  }
  return masks;
}

export function compact(masks, capacity) {
  if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > masks.length * 3 ||
    masks.length % 2 !== 0 || masks.length / 2 > VOXEL_MASK + 1) throw new RangeError('Invalid face capacity');
  const offsets = new Uint32Array(masks.length / 2);
  let count = 0;
  for (let voxel = 0; voxel < offsets.length; voxel++) {
    offsets[voxel] = count;
    for (let direction = 0; direction < 6; direction++) {
      const face = (masks[2 * voxel + (direction >= 3 ? 1 : 0)] >>> ((direction % 3) * 10)) & FACE_MASK;
      count += Number(face !== 0);
    }
  }
  if (count > capacity) return { count, overflow: true, words: new Uint32Array() };
  const words = new Uint32Array(count);
  for (let voxel = 0; voxel < offsets.length; voxel++) {
    let offset = offsets[voxel];
    for (let direction = 0; direction < 6; direction++) {
      const face = (masks[2 * voxel + (direction >= 3 ? 1 : 0)] >>> ((direction % 3) * 10)) & FACE_MASK;
      if (face) words[offset++] = voxel | direction << 18 | face << 21;
    }
  }
  return { count, overflow: false, words };
}

export function brightness(direction, level) {
  return faceTints[direction] * aoFactors[level];
}

export function decodeGeometry(input, words) {
  const { side, origin } = input;
  const voxels = voxelCount(side);
  const positions = [], normals = [], colorValues = [], indices = [], materialIds = [];
  for (const word of words) {
    const voxel = word & VOXEL_MASK;
    const direction = (word >>> 18) & 7;
    const material = (word >>> 21) & 3;
    if (word >>> 31 || voxel >= voxels || direction > 5 || material === 0) throw new RangeError('Invalid unit face word');
    const axis = direction >>> 1, u = (axis + 1) % 3, v = (axis + 2) % 3;
    const sign = direction % 2 ? 1 : -1;
    const levels = word >>> 23;
    const owner = [voxel % side + origin[0], Math.floor(voxel / side) % side + origin[1], Math.floor(voxel / side ** 2) + origin[2]];
    const shades = corners.map((_, corner) => brightness(direction, (levels >>> (2 * corner)) & 3));
    const base = materialIds.length * 4;
    for (const [corner, [du, dv]] of corners.entries()) {
      const position = [...owner], normal = [0, 0, 0];
      position[axis] += sign * 0.5;
      position[u] += du - 0.5;
      position[v] += dv - 0.5;
      normal[axis] = sign;
      positions.push(...position);
      normals.push(...normal);
      colorValues.push(...colors[material].map(channel => channel * shades[corner]), 1);
    }
    const triangles = diagonals[Number(shades[0] + shades[2] > shades[1] + shades[3])];
    for (let face = 0; face < 6; face += 3) {
      const [a, b, c] = triangles.slice(face, face + 3);
      indices.push(base + a, base + (sign > 0 ? b : c), base + (sign > 0 ? c : b));
    }
    materialIds.push(material);
  }
  return { positions, normals, colors: colorValues, indices, materialIds };
}
