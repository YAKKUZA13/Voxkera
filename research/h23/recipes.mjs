import assert from 'node:assert/strict';
import { compile, loadCharacterRecipe, loadRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset, VoxelStampRegistry } from '@voxkera/voxel-core';
import { fail } from './comparison.mjs';
import { rng } from './spatial.mjs';

export const characterId = 'character-v1-procedural-voxels/v1';
export const buildingId = 'building-v3-flat-parts/v1';
const dimensions = [0, 1, 2];

function boxContains({ min, max }, point) {
  return point.every((value, axis) => value >= min[axis] && value <= max[axis]);
}

function shapeExtent(shape, axis) {
  return shape.kind === 'box' ? [shape.min[axis], shape.max[axis]] :
    [Math.ceil(shape.center[axis] - shape.radii[axis]), Math.floor(shape.center[axis] + shape.radii[axis])];
}

function contains(shape, point) {
  if (shape.kind === 'box') return boxContains(shape, point);
  const [dx, dy, dz] = point.map((value, axis) => (value - shape.center[axis]) / shape.radii[axis]);
  return dx * dx + dy * dy + dz * dz <= 1;
}

// Independent enumeration of the part envelope, resolving last-wins by reverse scan.
function characterOracle(recipe) {
  const materials = new Map(recipe.palette.map(({ id, color }, index) => [id, { material: index, color }]));
  const parts = new Map();
  for (const part of recipe.parts) {
    const cells = new Map();
    if (part.shapes.length) {
      const extents = dimensions.map(axis => part.shapes.map(shape => shapeExtent(shape, axis)));
      const min = extents.map(axis => Math.min(...axis.map(([start]) => start)));
      const max = extents.map(axis => Math.max(...axis.map(([, end]) => end)));
      for (let z = min[2]; z <= max[2]; z++) {
        for (let y = min[1]; y <= max[1]; y++) {
          for (let x = min[0]; x <= max[0]; x++) {
            const shape = part.shapes.findLast(candidate => contains(candidate, [x, y, z]));
            if (shape) cells.set(`${x},${y},${z}`, materials.get(shape.color));
          }
        }
      }
    }
    parts.set(part.id, { parent: part.parent, pivot: part.pivot, cells });
  }
  return parts;
}

export function characterInput(seed) {
  const next = rng(seed);
  const integer = limit => Math.floor(next() * limit);
  const position = () => dimensions.map(() => integer(7) - 3);
  const parts = Array.from({ length: 1 + integer(6) }, (_, index) => {
    const min = position();
    const max = min.map(value => value + integer(4));
    const center = min.map(value => value + integer(3) / 4);
    return {
      id: `part-${index}`, ...(index > 0 && { parent: `part-${integer(index)}` }), pivot: position(),
      shapes: [
        { kind: 'box', min, max, color: 'stone' },
        { kind: 'ellipsoid', center, radii: [1.5, 1 + integer(3) / 2, 1.75], color: 'accent' },
      ],
    };
  });
  const root = parts[0].id;
  if (next() < 0.5) parts.reverse();
  return {
    formatVersion: 1, kind: 'character', id: 'oracle-fixture', parts,
    palette: [{ id: 'stone', color: [0.2, 0.5, 0.8] }, { id: 'accent', color: [0.95, 0.4, 0.2] }],
    sockets: [{ id: 'root-socket', part: root, position: [1, 0, 0] }], clips: [],
    budget: { maxCandidateCells: 4096, maxMeshingCells: 4096, maxVoxels: 4096 },
    quality: { criticalFeatures: ['Overlap and palette priority'], requiredViews: ['front'] },
  };
}

export function characterCase(source) {
  const recipe = JSON.parse(source);
  const expected = characterOracle(recipe);
  const parsed = loadCharacterRecipe(source);
  if (!parsed.ok) fail('character-load', parsed.errors);
  const result = compileCharacterAsset(parsed.recipe);
  if (!result.ok) fail('character-compile', result.errors);
  const { asset } = result;
  assert.equal(asset.character.name, recipe.id);
  assert.deepEqual(asset.recipe.sockets, recipe.sockets);
  const seen = new Set();
  let voxels = 0;
  let overriddenCells = 0;
  function verify(node, parent) {
    const reference = expected.get(node.name);
    if (!reference || seen.has(node.name)) fail('character-part', { part: node.name });
    seen.add(node.name);
    assert.deepEqual({ pivot: node.pivot, parent }, { pivot: reference.pivot, parent: reference.parent });
    assert.equal(node.voxels.length, reference.cells.size);
    const cells = new Set();
    for (const voxel of node.voxels) {
      const key = `${voxel.x},${voxel.y},${voxel.z}`;
      const material = reference.cells.get(key);
      if (!material || cells.has(key) || ![voxel.sx, voxel.sy, voxel.sz].every(side => side === 1)) {
        fail('character-occupancy', { part: node.name, key, voxel });
      }
      cells.add(key);
      assert.deepEqual({ material: voxel.material, color: voxel.color }, material, JSON.stringify({ part: node.name, key }));
      voxels++;
      const part = recipe.parts.find(part => part.id === node.name);
      if (part.shapes.filter(shape => contains(shape, [voxel.x, voxel.y, voxel.z])).length > 1) overriddenCells++;
    }
    node.children.forEach(child => verify(child, node.name));
  }
  verify(asset.character.root);
  assert.equal(seen.size, expected.size);
  assert.equal(voxels, asset.metrics.voxels);
  assert.equal(seen.size, asset.metrics.parts);
  assert.deepEqual(compileCharacterAsset(JSON.parse(source)), result, 'Independent JSON decode must be deterministic');
  return { parts: seen.size, voxels, overriddenCells };
}

export function characterInvalidCases() {
  const cases = [
    { type: 'load', source: '{', code: 'InvalidJson' },
    { change: recipe => { recipe.formatVersion = 2; }, code: 'InvalidStructure' },
    { change: recipe => { recipe.parts[0].shapes[0].color = 'ghost'; }, code: 'UnknownColor' },
    { change: recipe => { recipe.budget.maxVoxels = 1; }, code: 'VoxelBudget' },
    { change: recipe => { recipe.budget.maxCandidateCells = 1; }, code: 'CandidateBudget' },
    { change: recipe => { recipe.parts[0].shapes = [
      { kind: 'ellipsoid', center: [.5, .5, .5], radii: [.2, .2, .2], color: 'stone' },
    ]; }, code: 'EmptyGeometry' },
  ];
  return cases.map(({ type, source, change, code }) => {
    const input = characterInput(417);
    change?.(input);
    const result = type === 'load' ? loadCharacterRecipe(source) : compileCharacterAsset(input);
    assert.ok(!result.ok && result.errors.some(issue => issue.code === code), JSON.stringify(result));
    return code;
  });
}

const registry = new VoxelStampRegistry();
const box = { asset: 'box', params: { w: { Float: 2 } }, label: 'stone' };
const at = pos => ({ type: 'At', pos });
const ordered = (id, position, rotation) => ({ id, ...box, position, rotation });

export function buildingInput(seed) {
  const next = rng(seed);
  const int = limit => Math.floor(next() * limit);
  const position = () => dimensions.map(() => int(15) - 7);
  const base = position(), groupBase = position(), offset = position();
  const turn = int(4), yaw = turn * 90, rotation = [int(6) * 15, yaw, int(6) * 15];
  const count = 1 + int(6), step = 1 + int(4), rowStart = position();
  const recipe = {
    format_version: 3, name: 'building-oracle', palette: 'stone', seed, units: [
      { type: 'Part', id: 'part', ...box, at: at(base), rotation },
      { type: 'Group', id: 'group', at: at(groupBase), rotation_y: yaw, parts: [{ id: 'a', ...box, offset, rotation }] },
      { type: 'Mirror', id: 'mirror', of: 'group' },
      { type: 'Row', id: 'row', ...box, start: at(rowStart), count, step, dir: [0, 0, -5], yaw },
    ],
  };
  return recipe;
}

function buildingOracle(recipe) {
  const [part, group, , row] = recipe.units;
  const [dx, dy, dz] = group.parts[0].offset;
  const directions = [[dx, dz], [dz, -dx], [-dx, -dz], [-dz, dx]];
  const [x, z] = directions[group.rotation_y / 90];
  const groupPosition = [group.at.pos[0] + x, group.at.pos[1] + dy, group.at.pos[2] + z];
  return [
    ordered('part', part.at.pos, part.rotation),
    ordered('group.a', groupPosition, group.parts[0].rotation),
    ordered('mirror.a', [-groupPosition[0], groupPosition[1], groupPosition[2]],
      [group.parts[0].rotation[0], -group.parts[0].rotation[1], -group.parts[0].rotation[2]]),
    ...Array.from({ length: row.count }, (_, index) => ordered(`row.${index}`,
      [row.start.pos[0], row.start.pos[1], row.start.pos[2] - index * row.step], [0, row.yaw, 0])),
  ];
}

export function buildingCase(recipe) {
  const expected = buildingOracle(recipe);
  const actual = compile(loadRecipe(JSON.stringify(recipe)), registry);
  if (!actual.ok) fail('building-compile', actual.errors);
  assert.equal(actual.recipe.format_version, 2);
  assert.equal(actual.recipe.parts.length, expected.length);
  for (const [index, reference] of expected.entries()) {
    const { position, rotation, ...data } = actual.recipe.parts[index];
    const { position: referencePosition, rotation: referenceRotation, ...metadata } = reference;
    assert.deepEqual(data, metadata);
    assert.ok(position.every((value, axis) => Math.abs(value - referencePosition[axis]) <= 1e-12));
    assert.ok(rotation.every((value, axis) => Math.abs(value - referenceRotation[axis]) <= 1e-12));
  }
  return { parts: expected.length };
}

export function buildingInvalidCases() {
  const cases = [
    { kind: 'UnknownAsset', change: recipe => { recipe.units[0].asset = 'ghost'; } },
    { kind: 'UnknownRef', change: recipe => { recipe.units[2].of = 'ghost'; } },
    { kind: 'RowCountOutOfRange', change: recipe => { recipe.units[3].count = 0; } },
  ];
  return cases.map(({ kind, change }) => {
    const recipe = buildingInput(417);
    change(recipe);
    const result = compile(recipe, registry);
    assert.ok(!result.ok && result.errors.some(issue => issue.kind === kind), JSON.stringify(result));
    return kind;
  });
}
