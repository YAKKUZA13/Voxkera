import { colors } from '../../examples/terrain/src/world.ts';
import { fail } from './comparison.mjs';

// Independent of the dense/sparse sweep, greedy merge and chunk clipping.
export const contractId = 'terrain-greedy-unit-faces/v1';
const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
const axes = [[1, 2], [2, 0], [0, 1]];
const aoFactors = [0.55, 0.72, 0.88, 1];
const epsilon = 1e-12;

export function validateInput({ origin, side, halo }) {
  if (!Array.isArray(origin) || origin.length !== 3 ||
    !origin.every(value => Number.isSafeInteger(value) && Math.abs(value) + 128 < 2 ** 52) ||
    !Number.isInteger(side) || side < 1 || side > 64 ||
    !(halo instanceof Uint8Array) || halo.length !== (side + 2) ** 3 ||
    halo.some(material => material >= colors.length)) {
    fail('input', { origin, side, length: halo?.length });
  }
}

export function haloIndex(side, x, y, z) {
  const pitch = side + 2;
  return x + 1 + pitch * (y + 1 + pitch * (z + 1));
}

function faceKey(owner, axis, sign) {
  return `${owner.join(',')}:${axis}:${sign}`;
}

export function referenceFaces(input) {
  validateInput(input);
  const { side, halo } = input;
  const faces = new Map();
  const read = ([x, y, z]) => halo[haloIndex(side, x, y, z)];
  for (let z = 0; z < side; z++) {
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const owner = [x, y, z];
        const material = read(owner);
        if (!material) continue;
        for (const [axis, [u, v]] of axes.entries()) {
          for (const sign of [-1, 1]) {
            const front = owner.slice();
            front[axis] += sign;
            if (read(front)) continue;
            const tint = axis === 1 ? (sign > 0 ? 1 : 0.38) : 0.6;
            const ao = corners.map(([highU, highV]) => {
              const uEdge = front.slice();
              const vEdge = front.slice();
              const diagonal = front.slice();
              const du = highU ? 1 : -1;
              const dv = highV ? 1 : -1;
              uEdge[u] += du;
              vEdge[v] += dv;
              diagonal[u] += du;
              diagonal[v] += dv;
              const a = Boolean(read(uEdge));
              const b = Boolean(read(vEdge));
              return a && b ? 0 : 3 - Number(a) - Number(b) - Number(Boolean(read(diagonal)));
            });
            faces.set(faceKey(owner, axis, sign), { material, shades: ao.map(level => tint * aoFactors[level]) });
          }
        }
      }
    }
  }
  return faces;
}

function readQuad(geometry, input, quad) {
  const { positions, normals, indices } = geometry;
  const base = quad * 4;
  const normal = normals.slice(base * 3, base * 3 + 3);
  const axis = normal.findIndex(value => Math.abs(value) === 1);
  if (axis < 0 || !normal.every((value, dimension) => dimension === axis || value === 0)) {
    fail('orientation', { quad, normal });
  }
  for (let corner = 0; corner < 4; corner++) {
    if (!normal.every((value, dimension) => normals[(base + corner) * 3 + dimension] === value)) {
      fail('orientation', { quad, corner, normal });
    }
  }
  const sign = normal[axis];
  const [u, v] = axes[axis];
  const points = corners.map((_, corner) => [0, 1, 2].map(dimension =>
    positions[(base + corner) * 3 + dimension] - input.origin[dimension] + 0.5));
  const plane = points[0][axis];
  const lowU = Math.min(...points.map(point => point[u]));
  const highU = Math.max(...points.map(point => point[u]));
  const lowV = Math.min(...points.map(point => point[v]));
  const highV = Math.max(...points.map(point => point[v]));
  const depth = plane - (sign === 1 ? 1 : 0);
  if (!points.every(point => point.every(Number.isSafeInteger) && point[axis] === plane) ||
    depth < 0 || depth >= input.side || lowU < 0 || lowV < 0 || highU > input.side || highV > input.side ||
    highU <= lowU || highV <= lowV) {
    fail('bounds', { quad, axis, sign, points });
  }
  const vertexAtCorner = corners.map(([highUCorner, highVCorner]) => points.findIndex(point =>
    point[u] === (highUCorner ? highU : lowU) && point[v] === (highVCorner ? highV : lowV)));
  if (vertexAtCorner.includes(-1)) fail('bounds', { quad, reason: 'missing rectangle corner', points });

  const faceIndices = Array.from(indices.slice(quad * 6, quad * 6 + 6));
  const triangles = [];
  for (let i = 0; i < 6; i += 3) {
    const triangle = faceIndices.slice(i, i + 3);
    const [a, b, c] = triangle.map(index => points[index - base]);
    if (!a || !b || !c) fail('orientation', { quad, triangle, reason: 'index outside its quad' });
    const determinant = (b[u] - a[u]) * (c[v] - a[v]) - (b[v] - a[v]) * (c[u] - a[u]);
    if (Math.sign(determinant) !== sign) fail('orientation', { quad, triangle, reason: 'triangle winding' });
    triangles.push(triangle.map(index => vertexAtCorner.indexOf(index - base)).sort().join(''));
  }
  const partition = triangles.sort().join('/');
  if (partition !== '012/023' && partition !== '013/123') {
    fail('orientation', { quad, partition, reason: 'triangles do not tile the rectangle' });
  }
  return { axis, sign, u, v, depth, lowU, highU, lowV, highV, vertexAtCorner };
}

function checkColor(geometry, quad, vertex, material, shade, detail) {
  const expected = colors[material].map(channel => channel * shade).concat(1);
  const offset = (quad * 4 + vertex) * 4;
  const actual = Array.from(geometry.colors.slice(offset, offset + 4));
  if (!actual.every((channel, index) => Math.abs(channel - expected[index]) <= epsilon)) {
    fail('ao', { ...detail, quad, vertex, expected, actual });
  }
}

export function compareGeometry(input, geometry, expected = referenceFaces(input)) {
  const { positions, normals, colors: outputColors, indices, materialIds } = geometry;
  const quads = positions.length / 12;
  if (!Number.isInteger(quads) || normals.length !== quads * 12 || outputColors.length !== quads * 16 ||
    indices.length !== quads * 6 || (materialIds?.length ?? 0) !== quads) {
    fail('shape', { quads, normals: normals.length, colors: outputColors.length, indices: indices.length,
      materials: materialIds?.length });
  }
  const seen = new Set();
  for (let quad = 0; quad < quads; quad++) {
    const { axis, sign, u, v, depth, lowU, highU, lowV, highV, vertexAtCorner } = readQuad(geometry, input, quad);
    const merged = highU - lowU > 1 || highV - lowV > 1;
    let mergedShade;
    for (let tu = lowU; tu < highU; tu++) {
      for (let tv = lowV; tv < highV; tv++) {
        const owner = [0, 0, 0];
        owner[axis] = depth;
        owner[u] = tu;
        owner[v] = tv;
        const key = faceKey(owner, axis, sign);
        if (seen.has(key)) fail('coverage', { key, quad, reason: 'duplicate face' });
        seen.add(key);
        const face = expected.get(key);
        if (!face) fail('coverage', { key, quad, reason: 'unexpected face or halo seam' });
        if (materialIds[quad] !== face.material) {
          fail('material', { key, quad, expected: face.material, actual: materialIds[quad] });
        }
        if (merged) {
          mergedShade ??= face.shades[0];
          if (!face.shades.every(shade => shade === mergedShade)) {
            fail('ao', { key, quad, reason: 'an AO gradient was merged', expected: face.shades });
          }
        } else {
          face.shades.forEach((shade, corner) =>
            checkColor(geometry, quad, vertexAtCorner[corner], face.material, shade, { key, corner }));
        }
      }
    }
    if (merged) {
      vertexAtCorner.forEach(vertex => checkColor(geometry, quad, vertex, materialIds[quad], mergedShade));
    }
  }
  if (seen.size !== expected.size) {
    const missing = [...expected.keys()].find(key => !seen.has(key));
    fail('coverage', { expected: expected.size, actual: seen.size, missing });
  }
  return { unitFaces: seen.size, quads };
}

export const voxelFaces = { id: contractId, reference: referenceFaces, compare: compareGeometry };
