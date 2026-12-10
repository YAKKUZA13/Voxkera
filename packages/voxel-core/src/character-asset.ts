import {
  characterShapeBounds, loadCharacterRecipe, validateCharacterRecipe,
  type CharacterRecipeResult,
  type CharacterAssetIssue, type CharacterRecipeV1,
} from '@voxkera/engine-recipe';
import type { CharacterDef, PartNode } from './voxel-parts-types.js';
import type { RGB, Voxel } from './types.js';

export interface CompiledCharacterAsset {
  character: CharacterDef;
  recipe: CharacterRecipeV1;
  metrics: { parts: number; voxels: number; candidateCells: number; meshingCells: number };
}
export type CharacterAssetResult =
  | { ok: true; asset: CompiledCharacterAsset }
  | { ok: false; errors: CharacterAssetIssue[] };

/** Validates before allocating voxels; no app/renderer, IO, eval or random state. */
export function compileCharacterAsset(input: unknown): CharacterAssetResult {
  return compileValidated(validateCharacterRecipe(input));
}

/** Parses and validates a recipe once. Preflight can check runtime roles before allocating voxels. */
export function compileCharacterAssetText(source: string, preflight?: (recipe: CharacterRecipeV1) => void): CharacterAssetResult {
  const parsed = loadCharacterRecipe(source);
  if (parsed.ok) preflight?.(parsed.recipe);
  return compileValidated(parsed);
}

function compileValidated(parsed: CharacterRecipeResult): CharacterAssetResult {
  if (!parsed.ok) return parsed;
  const { recipe } = parsed;
  const palette = new Map(recipe.palette.map(entry => [entry.id, entry.color]));
  const materialIds = new Map(recipe.palette.map((entry, index) => [entry.id, index]));
  const nodes = new Map<string, PartNode>();
  // Recipe validation bounds spatial coordinates to ±256 and ellipsoid radii to 64.
  const axisLimit = 320;
  const stride = 2 * axisLimit + 1;
  let count = 0;
  for (const [index, part] of recipe.parts.entries()) {
    const cells = new Map<number, Voxel>();
    for (const shape of part.shapes) {
      const { min, max } = characterShapeBounds(shape);
      for (let x = min[0]!; x <= max[0]!; x++) for (let y = min[1]!; y <= max[1]!; y++) for (let z = min[2]!; z <= max[2]!; z++) {
        if (shape.kind === 'ellipsoid' && [x, y, z].reduce((sum, value, axis) =>
          sum + ((value - shape.center[axis]!) / shape.radii[axis]!) ** 2, 0) > 1) continue;
        const key = x + axisLimit + stride * (y + axisLimit + stride * (z + axisLimit));
        if (!cells.has(key) && ++count > recipe.budget.maxVoxels) return { ok: false, errors: [{
          path: '/budget/maxVoxels', code: 'VoxelBudget', message: 'Generated voxel budget exceeded',
        }] };
        cells.set(key, { x, y, z, sx: 1, sy: 1, sz: 1, color: [...palette.get(shape.color)!] as RGB, material: materialIds.get(shape.color)! });
      }
    }
    if (part.shapes.length && cells.size === 0) return { ok: false, errors: [{
      path: `/parts/${index}/shapes`, code: 'EmptyGeometry', message: 'Shapes do not contain any integer voxel centre',
    }] };
    nodes.set(part.id, { name: part.id, pivot: [...part.pivot], voxels: [...cells.values()], children: [] });
  }
  for (const part of recipe.parts) if (part.parent) nodes.get(part.parent)!.children.push(nodes.get(part.id)!);
  const root = nodes.get(recipe.parts.find(part => part.parent === undefined)!.id)!;
  return { ok: true, asset: {
    character: { name: recipe.id, root, animKind: 'static' }, recipe,
    metrics: { parts: nodes.size, voxels: count, candidateCells: parsed.candidateCells, meshingCells: parsed.meshingCells },
  } };
}
