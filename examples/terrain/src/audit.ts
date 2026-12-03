import { colors, type Point, type World } from './world.js';
import { isMeshBuffers, packMeshBuffers, type TerrainMesh } from './mesh-buffers.js';

const ao = [0.55, 0.72, 0.88, 1];
const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

function require(condition: boolean, problem: string): asserts condition {
  if (!condition) throw new Error(`Terrain surface: ${problem}`);
}

/** Reconstruct unit faces from emitted quads and compare with occupancy in the whole world. */
export function auditSurface(world: World, meshes: ReadonlyMap<number, TerrainMesh>) {
  const seen = new Uint8Array(world.cells.length);
  const materials = new Set<number>();
  let unitFaces = 0, quads = 0, seamFaces = 0;
  for (const [chunk, mesh] of meshes) {
    const typed = isMeshBuffers(mesh);
    const origin = world.origin(chunk);
    for (let quad = 0; quad * 12 < mesh.positions.length; quad++) {
      const position = quad * 12, normal = mesh.normals.slice(position, position + 3);
      const axis = normal.findIndex(Boolean), sign = normal[axis];
      require(axis >= 0 && Math.abs(sign) === 1 && normal.filter(Boolean).length === 1, 'non-axis-aligned normal');
      const u = (axis + 1) % 3, v = (axis + 2) % 3;
      const plane = mesh.positions[position + axis];
      const u0 = mesh.positions[position + u], u1 = mesh.positions[position + 6 + u];
      const v0 = mesh.positions[position + v], v1 = mesh.positions[position + 6 + v];
      const width = u1 - u0, height = v1 - v0;
      require([plane, u0, u1, v0, v1].every(value => Number.isInteger(value + .5)) && width > 0 && height > 0, 'quad grid bounds');
      for (let corner = 0; corner < 4; corner++) {
        const offset = position + corner * 3;
        require(mesh.positions[offset + axis] === plane &&
          mesh.positions[offset + u] === (corner === 1 || corner === 2 ? u1 : u0) &&
          mesh.positions[offset + v] === (corner >= 2 ? v1 : v0), 'quad corners');
        require(normal.every((value, dimension) => value === mesh.normals[offset + dimension]), 'vertex normal');
      }
      const indices = mesh.indices.slice(quad * 6, quad * 6 + 6);
      require(indices.length === 6 && indices.every(Number.isInteger) && new Set(indices).size === 4, 'four distinct indexed corners');
      const faceIndices = Array.from(indices, index => (index - quad * 4) * 3 + position);
      for (let triangle = 0; triangle < 6; triangle += 3) {
        const [a, b, c] = faceIndices.slice(triangle, triangle + 3);
        const area = (mesh.positions[b + u] - mesh.positions[a + u]) * (mesh.positions[c + v] - mesh.positions[a + v]) -
          (mesh.positions[b + v] - mesh.positions[a + v]) * (mesh.positions[c + u] - mesh.positions[a + u]);
        require(area === sign * width * height * (typed ? -1 : 1) &&
          [a, b, c].every(value => value >= position && value < position + 12), 'triangle winding');
      }
      const material = mesh.materialIds[quad];
      materials.add(material);
      quads++;
      for (let cu = u0 + .5; cu < u1; cu++) for (let cv = v0 + .5; cv < v1; cv++) {
        const cell: Point = [0, 0, 0];
        cell[axis] = plane - sign * .5; cell[u] = cu; cell[v] = cv;
        require(cell.every((value, dimension) => value >= origin[dimension] && value < origin[dimension] + world.regionSide), 'face owned by a different region');
        const front = [...cell] as Point;
        front[axis] += sign;
        require(material > 0 && world.read(...cell) === material && world.read(...front) === 0, 'hidden face or incorrect material');
        if (axis !== 1 && front[axis] >= 0 && front[axis] < (axis === 0 ? world.width : world.depth) &&
          Math.floor(cell[axis] / world.side) !== Math.floor(front[axis] / world.side)) seamFaces++;
        const cellIndex = cell[0] + world.width * (cell[1] + world.side * cell[2]);
        const bit = 1 << (axis * 2 + Number(sign > 0));
        require(!(seen[cellIndex] & bit), 'duplicate face');
        seen[cellIndex] |= bit;
        unitFaces++;
        for (const [corner, [du, dv]] of corners.entries()) {
          front[u] += du;
          const edgeU = Number(Boolean(world.read(...front)));
          front[v] += dv;
          const diagonal = Number(Boolean(world.read(...front)));
          front[u] -= du;
          const edgeV = Number(Boolean(world.read(...front)));
          front[v] -= dv;
          const level = edgeU && edgeV ? 0 : 3 - edgeU - edgeV - diagonal;
          const brightness = ao[level] * (axis === 1 ? (sign > 0 ? 1 : .38) : .6);
          const color = quad * 16 + corner * 4;
          require(colors[material].every((value, channel) => {
            const expected = value * brightness;
            return Math.abs(mesh.colors[color + channel] - (typed ? Math.fround(expected) : expected)) < 1e-8;
          }) &&
            mesh.colors[color + 3] === 1, 'incorrect ambient occlusion or color');
        }
      }
    }
  }
  let expected = 0;
  for (let z = 0; z < world.depth; z++) for (let y = 0; y < world.side; y++) for (let x = 0; x < world.width; x++) {
    if (!world.read(x, y, z)) continue;
    expected += Number(!world.read(x - 1, y, z)) + Number(!world.read(x + 1, y, z)) +
      Number(!world.read(x, y - 1, z)) + Number(!world.read(x, y + 1, z)) +
      Number(!world.read(x, y, z - 1)) + Number(!world.read(x, y, z + 1));
  }
  require(unitFaces === expected, 'missing unit faces');
  return { unitFaces, quads, seamFaces, materials: [...materials].sort((a, b) => a - b) };
}

export async function fingerprintMeshes(meshes: Iterable<readonly [number, TerrainMesh]>) {
  const digests = await Promise.all([...meshes].sort(([a], [b]) => a - b).map(async ([id, mesh]) => {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', isMeshBuffers(mesh) ? mesh.buffer : packMeshBuffers(mesh).buffer));
    return [id, [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('')];
  }));
  return Object.fromEntries(digests);
}
