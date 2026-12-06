import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function sampleRecipe(size = 1) {
  return {
    formatVersion: 1, kind: 'character', id: 'ir-oracle',
    palette: [{ id: 'base', color: [0.2, 0.4, 0.6] }, { id: 'accent', color: [0.95, 0.3, 0.2] }],
    parts: Array.from({ length: size }, (_, index) => ({
      id: `part-${index}`, ...(index && { parent: `part-${index - 1}` }), pivot: [0, index, 0],
      shapes: [
        { kind: 'box', min: [0, 0, 0], max: [2, 2, 2], color: 'base' },
        { kind: 'ellipsoid', center: [.25, 1, 1.5], radii: [2, 1.75, 1.5], color: 'accent' },
      ],
    })).reverse(),
    sockets: [{ id: 'tip', part: `part-${size - 1}`, position: [1, 2, 3] }],
    clips: [], budget: { maxCandidateCells: 32_000, maxMeshingCells: 32_000, maxVoxels: 32_000 },
    quality: { criticalFeatures: ['Overlap and shape sharing'], requiredViews: ['front'] },
  };
}

export async function inputs(root, waveA) {
  const local = ['copper-owl', 'warden', 'black-gold-knight'].map(id =>
    [id, readFileSync(path.join(root, 'examples/character/public/characters', id + '.json'), 'utf8')]);
  const { modelFixtures } = await import(pathToFileURL(path.join(waveA, 'scripts/benchmark-models.mjs')).href);
  const variants = modelFixtures(Buffer.from(local[2][1]), 16).variants.map(({ text }) => text);
  const negatives = JSON.stringify(sampleRecipe()).replace('"min":[0,0,0]', '"min":[-0,0,0]');
  const variantsSmall = Array.from({ length: 16 }, (_, index) => {
    const recipe = sampleRecipe(8);
    recipe.id = `ir-var-${index}`;
    recipe.palette[0].color[1] = (index + 1) / 17;
    return JSON.stringify(recipe);
  });
  return { local, variants, variantsSmall, negatives, deep: JSON.stringify(sampleRecipe(24)) };
}
