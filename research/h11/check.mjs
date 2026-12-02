import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { makeWorld, chunkCount, colors, toggleSeam } from './dist/src/world.mjs';
import { clipMesh, meshJob, quadWords } from './dist/src/mesh.mjs';
import { computeGreedyGeometry } from './dist/engine/voxel-greedy.js';

function key(axis, direction, cell) {
  return `${axis}/${direction}/${cell.join(',')}`;
}

function unitFaces(meshes) {
  const faces = new Map();
  for (const packed of meshes) {
    for (let at = 0; at < packed.length; at += quadWords) {
      const normal = packed.slice(at + 12, at + 15);
      const axis = normal.findIndex(Boolean);
      const sign = normal[axis];
      assert.ok(axis >= 0 && (sign === -1 || sign === 1) && normal.filter(Boolean).length === 1);
      const u = (axis + 1) % 3, v = (axis + 2) % 3;
      const plane = packed[at + axis];
      const minU = packed[at + u], maxU = packed[at + 6 + u];
      const minV = packed[at + v], maxV = packed[at + 6 + v];
      const width = maxU - minU, height = maxV - minV;
      assert.ok(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0);
      assert.ok([plane, minU, minV].every(value => Number.isInteger(value + 0.5)));
      const position = (i, field) => packed[at + i * 3 + field];
      const corners = packed.slice(at + 24, at + 40);
      for (let i = 0; i < 4; i++) {
        assert.deepEqual(packed.slice(at + 12 + i * 3, at + 15 + i * 3), normal);
        assert.equal(position(i, axis), plane);
        assert.equal(position(i, u), i === 1 || i === 2 ? maxU : minU);
        assert.equal(position(i, v), i >= 2 ? maxV : minV);
        if (width > 1 || height > 1) assert.deepEqual(corners.slice(i * 4, i * 4 + 4), corners.slice(0, 4));
      }
      const indices = packed.slice(at + 40, at + 46);
      assert.equal(new Set(indices).size, 4);
      assert.ok(indices.every(index => Number.isInteger(index) && index >= 0 && index < 4));
      for (let tri = 0; tri < 6; tri += 3) {
        const [a, b, c] = indices.slice(tri, tri + 3);
        const area = (position(b, u) - position(a, u)) * (position(c, v) - position(a, v)) -
          (position(b, v) - position(a, v)) * (position(c, u) - position(a, u));
        assert.equal(area, sign * width * height, 'Triangle winding disagrees with normal');
      }
      for (let cu = 0; cu < width; cu++) {
        for (let cv = 0; cv < height; cv++) {
          const cell = [0, 0, 0];
          cell[axis] = plane - sign * 0.5; cell[u] = minU + cu + 0.5; cell[v] = minV + cv + 0.5;
          const id = key(axis, sign, cell);
          assert.ok(!faces.has(id), `Duplicate face ${id}`);
          faces.set(id, { material: packed[at + 46], corners });
        }
      }
    }
  }
  return faces;
}

const ao = [0.55, 0.72, 0.88, 1];
function expectedCorners(world, cell, material, axis, sign) {
  const u = (axis + 1) % 3, v = (axis + 2) % 3;
  const front = cell.slice();
  front[axis] += sign;
  const result = [];
  for (const [du, dv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const neighborU = front.slice(), neighborV = front.slice(), corner = front.slice();
    neighborU[u] += du; neighborV[v] += dv; corner[u] += du; corner[v] += dv;
    const edgeU = Number(Boolean(world.read(...neighborU)));
    const edgeV = Number(Boolean(world.read(...neighborV)));
    const diagonal = Number(Boolean(world.read(...corner)));
    const darkness = edgeU && edgeV ? 0 : 3 - edgeU - edgeV - diagonal;
    const brightness = ao[darkness] * (axis === 1 ? (sign > 0 ? 1 : 0.38) : 0.6);
    result.push(...colors[material].map(channel => channel * brightness), 1);
  }
  return result;
}

function checkWorld(world, compareUnion) {
  const byChunk = Array.from({ length: chunkCount }, (_, id) => meshJob(world.prepare(id)).geometry);
  const surface = unitFaces(byChunk);
  let faces = 0, seamFaces = 0, occludedSeamFaces = 0;
  let allVoxels;
  if (compareUnion) allVoxels = [];
  for (let z = 0; z < world.depth; z++) {
    for (let y = 0; y < world.side; y++) {
      for (let x = 0; x < world.width; x++) {
        const material = world.read(x, y, z);
        if (!material) continue;
        const cell = [x, y, z];
        allVoxels?.push({ x, y, z, sx: 1, sy: 1, sz: 1, material, color: colors[material] });
        for (let axis = 0; axis < 3; axis++) {
          for (const sign of [-1, 1]) {
            const other = cell.slice(); other[axis] += sign;
            const onSeam = axis !== 1 && other[axis] >= 0 && other[axis] < (axis === 0 ? world.width : world.depth) &&
              Math.floor(other[axis] / world.side) !== Math.floor(cell[axis] / world.side);
            if (world.read(...other)) {
              if (onSeam) occludedSeamFaces++;
              continue;
            }
            const id = key(axis, sign, cell);
            assert.deepEqual(surface.get(id), { material, corners: expectedCorners(world, cell, material, axis, sign) }, id);
            faces++;
            if (onSeam) seamFaces++;
          }
        }
      }
    }
  }
  assert.equal(surface.size, faces, 'Unexpected faces');
  let unionFaces = null, spanningUnionQuads = null;
  if (allVoxels) {
    const source = computeGreedyGeometry(allVoxels, false);
    const union = unitFaces([clipMesh(source, [0, 0, 0], world.width)]);
    spanningUnionQuads = 0;
    for (let v = 0; v < source.positions.length; v += 12) {
      if ([0, 2].some(axis => Math.floor((source.positions[v + axis] + 0.5) / world.side) <
        Math.floor((source.positions[v + 6 + axis] - 0.5) / world.side))) spanningUnionQuads++;
    }
    assert.deepEqual(surface, union);
    unionFaces = union.size;
  }
  return { faces, seamFaces, occludedSeamFaces, unionFaces, spanningUnionQuads };
}

const validations = [];
for (const side of [16, 32]) {
  for (const fixture of ['empty', 'solid', 'mixed']) {
    const world = makeWorld(side, fixture, 417);
    validations.push({ side, fixture, ...checkWorld(world, true) });
    if (fixture === 'mixed') {
      toggleSeam(world);
      validations.push({ side, fixture: 'mixed-edited', ...checkWorld(world, false) });
    }
  }
  const corner = makeWorld(side, 'empty', 417);
  corner.change(side - 1, 4, side - 1, 1);
  corner.change(side, 5, side - 1, 2);
  corner.change(side - 1, 5, side, 2);
  corner.change(side, 5, side, 3);
  validations.push({ side, fixture: 'corner-ao', ...checkWorld(corner, true) });
  const neighborOnly = makeWorld(side, 'empty', 417);
  neighborOnly.change(side, 4, 1, 3);
  assert.equal(meshJob(neighborOnly.prepare(0)).geometry.length, 0);
  validations.push({ side, fixture: 'empty-owner-solid-neighbor', ...checkWorld(neighborOnly, true) });

  // Negative control. A missing +X halo creates a spurious face in a fully
  // occluded seam. Check the same mesher output with and without that layer.
  const dense = makeWorld(side, 'solid', 417);
  const valid = unitFaces([meshJob(dense.prepare(0)).geometry]);
  const noHalo = dense.prepare(0);
  const stride = side + 2;
  for (let z = 0; z < stride; z++) {
    for (let y = 0; y < stride; y++) noHalo.halo[stride - 1 + stride * (y + stride * z)] = 0;
  }
  const faulty = unitFaces([meshJob(noHalo).geometry]);
  const buried = key(0, 1, [side - 1, 2, 1]);
  assert.ok(!valid.has(buried) && faulty.has(buried));
  validations.push({ side, fixture: 'omitted-halo-negative-control', falseFaceDetected: true });
}
assert.ok(validations.some(row => row.fixture === 'solid' && row.spanningUnionQuads > 0));
const evidence = { geometry: 'per-unit coverage, material, normal, winding and four AO/color samples', validations };
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ cases: validations.length, unitFaces: validations.reduce((n, row) => n + (row.faces ?? 0), 0) }));
