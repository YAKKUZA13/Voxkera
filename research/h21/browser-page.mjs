import { compileCharacterAsset, computeGreedyGeometry } from '@voxkera/voxel-core';
import knight from '../../examples/character/public/characters/black-gold-knight.json?raw';
import owl from '../../examples/asset-game/public/assets/studio-owl.json?raw';
import { colors, makeWorld } from '../../examples/terrain/src/world.ts';

const seed = 417;
const voxel = (x, y, z, color, material) => ({ x, y, z, sx: 1, sy: 1, sz: 1, color, material });
const { read } = makeWorld(32, 'sparse', seed, 1);
const terrain = [];
for (let z = 0; z < 32; z++) for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
  const material = read(x, y, z);
  if (material) terrain.push(voxel(x - 32, y, z - 32, colors[material], material));
}
const islands = copies => Array.from({ length: copies }, (_, index) =>
  terrain.map(item => ({ ...item, x: item.x + index * 512 }))).flat();

const knightVariants = [knight, ...Array.from({ length: 15 }, (_, index) => {
  const recipe = JSON.parse(knight);
  recipe.id = 'knight-h21-' + index;
  recipe.palette.find(entry => entry.id === 'armor').color[0] = (15 + index) / 100;
  return JSON.stringify(recipe);
})];
const boundaryRecipe = (() => {
  const recipe = JSON.parse(owl), palette = recipe.palette;
  recipe.parts[0].shapes = [
    { kind: 'ellipsoid', center: [-256, 8, 8], radii: [64, 0.125, 0.125], color: palette[0].id },
    { kind: 'box', min: [-256, 8, 8], max: [-254, 8, 8], color: palette[1].id },
  ];
  for (const part of recipe.parts.slice(1)) part.shapes = [];
  return JSON.stringify(recipe);
})();
const nearZero = voxel(-0, 0, 0, colors[1], 1);
const otherCells = [voxel(1, 0, 0, colors[2], 2), voxel(0, 1, 1, colors[3], 3)];
const scenarios = {
  'recipe-knight': { source: knight },
  'recipe-owl': { source: owl },
  'recipe-combined': { source: knight, mesh: true },
  'sparse-2': { voxels: islands(2) },
  'sparse-4': { voxels: islands(4) },
  'control-dense': { voxels: terrain },
  'oracle-recipe-boundary': { source: boundaryRecipe },
  'oracle-invalid-recipe': { source: '{}' },
  'oracle-sparse-boundary': { voxels: [nearZero, ...otherCells, voxel(-1900, -2, -2, colors[2], 2)] },
  'oracle-unsafe-extent': { voxels: [...otherCells, voxel(1, 1, 2 ** 51, colors[2], 2), voxel(10, -5, 0, colors[1], 1)] },
};

function compile(input, compileMeshes) {
  const result = compileCharacterAsset(JSON.parse(input));
  if (!result.ok || !compileMeshes) return result;
  const meshes = [];
  function visit(part) {
    if (part.voxels.length) meshes.push([part.name, computeGreedyGeometry(part.voxels, false)]);
    part.children.forEach(visit);
  }
  visit(result.asset.character.root);
  return { result, meshes };
}
function run(scenario, iteration = 0, churn = false) {
  if (scenario.source) {
    const source = churn && scenario.source === knight ? knightVariants[iteration % knightVariants.length] : scenario.source;
    return compile(source, scenario.mesh);
  }
  return computeGreedyGeometry(scenario.voxels, false);
}
function weight(result) {
  if (result.positions) return result.indices.length + result.positions.length;
  if (result.meshes) return result.result.asset.metrics.voxels + result.meshes.reduce((sum, [, mesh]) => sum + weight(mesh), 0);
  return result.ok ? result.asset.metrics.voxels : result.errors.length;
}
async function snapshot(result) {
  const json = JSON.stringify(result, (_, value) => Object.is(value, -0) ? '__negative_zero__' : value);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json)));
  return { hash: [...hash].map(byte => byte.toString(16).padStart(2, '0')).join(''), weight: weight(result),
    status: result.result?.ok || result.ok ? 'compiled' : result.positions ? 'meshed' : 'rejected' };
}
let last, retained;
let churnIteration = 0;
function measure(name, repeats) {
  const scenario = scenarios[name];
  const elapsed = [];
  let checksum = 0;
  let previousResult;
  for (let i = 0; i < repeats; i++) {
    previousResult = undefined;
    const start = performance.now();
    const result = run(scenario);
    elapsed.push(performance.now() - start);
    checksum += weight(result);
    previousResult = result;
  }
  last = previousResult;
  return { elapsed, checksum };
}

window.__h21 = {
  measure,
  oracle: async name => snapshot(run(scenarios[name])),
  names: () => Object.keys(scenarios),
  retainLast() { retained = last; return weight(retained); },
  dispose() { last = retained = undefined; },
  retainedWeights: () => [last, retained].filter(Boolean).map(weight),
  churn(repeats) {
    let checksum = 0;
    for (let i = 0; i < repeats; i++) {
      const name = ['recipe-knight', 'sparse-2', 'recipe-owl', 'sparse-4'][churnIteration % 4];
      const result = run(scenarios[name], Math.floor(churnIteration / 4), true);
      checksum += weight(result);
      retained = result;
      churnIteration++;
    }
    return { checksum, iterations: churnIteration };
  },
};

