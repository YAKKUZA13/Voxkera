const chunksX = 4;
const chunksZ = 2;
export const chunkCount = chunksX * chunksZ;
export const colors = [null, [0.42, 0.51, 0.63], [0.31, 0.45, 0.32], [0.58, 0.44, 0.28]];

function hash(x, z, seed) {
  let bits = Math.imul(x + seed, 0x85ebca6b) ^ Math.imul(z + seed, 0xc2b2ae35);
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
  return (bits ^ (bits >>> 15)) >>> 0;
}

export function makeWorld(side, fixture, seed) {
  const width = chunksX * side, depth = chunksZ * side;
  const voxels = new Uint8Array(width * side * depth);
  const versions = new Int32Array(chunkCount);
  versions.fill(1);
  const index = (x, y, z) => x + width * (y + side * z);
  const read = (x, y, z) => (
    x < 0 || y < 0 || z < 0 || x >= width || y >= side || z >= depth ? 0 : voxels[index(x, y, z)]
  );
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      const field = hash(x >> 2, z >> 2, seed);
      const hill = (side >> 1) + (field % 9) - 4;
      for (let y = 0; y < side; y++) {
        if (fixture === 'solid') voxels[index(x, y, z)] = 1;
        if (fixture === 'mixed' && y <= hill) {
          if (y > 2 && y < hill - 2 && hash(x + y * 137, z, seed) % 17 === 0) continue;
          voxels[index(x, y, z)] = y === hill ? 2 : y > hill - 3 ? 3 : 1;
        }
      }
    }
  }
  function change(x, y, z, material) {
    if (x < 0 || y < 0 || z < 0 || x >= width || y >= side || z >= depth) throw new RangeError('Outside world');
    if (read(x, y, z) === material) throw new Error('Edit must change a cell');
    voxels[index(x, y, z)] = material;
    versions[Math.floor(x / side) + chunksX * Math.floor(z / side)]++;
  }
  function bounds(id) {
    return [(id % chunksX) * side, 0, Math.floor(id / chunksX) * side];
  }
  function dependencies(id) {
    const [x, , z] = bounds(id);
    const col = x / side, row = z / side;
    const ids = [];
    for (let lz = Math.max(0, row - 1); lz <= Math.min(chunksZ - 1, row + 1); lz++) {
      for (let lx = Math.max(0, col - 1); lx <= Math.min(chunksX - 1, col + 1); lx++) ids.push(lx + chunksX * lz);
    }
    return ids;
  }
  function prepare(id) {
    const origin = bounds(id);
    const [x0, y0, z0] = origin;
    const halo = new Uint8Array((side + 2) ** 3);
    let offset = 0;
    for (let z = -1; z <= side; z++) {
      for (let y = -1; y <= side; y++) {
        for (let x = -1; x <= side; x++) halo[offset++] = read(x0 + x, y0 + y, z0 + z);
      }
    }
    return { id, side, origin, halo, stamps: dependencies(id).flatMap(neighbor => [neighbor, versions[neighbor]]) };
  }

  return { side, width, depth, bounds, read, change, prepare, versions };
}

export function toggleSeam(world) {
  const location = [world.side - 1, world.side >> 1, world.side >> 1];
  world.change(...location, world.read(...location) === 0 ? 2 : 0);
}

export function accept(world, mesh, published) {
  for (let i = 0; i < mesh.stamps.length; i += 2) {
    if (world.versions[mesh.stamps[i]] !== mesh.stamps[i + 1]) return false;
  }
  published.set(mesh.id, mesh);
  return true;
}
