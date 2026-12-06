import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { modelFixtures } from '../../scripts/benchmark-models.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const white = { id: 'cream', color: [.85, .72, .46] };
const small = {
  formatVersion: 1, kind: 'character', id: 'h30-small',
  palette: [white], sockets: [], clips: [],
  budget: { maxCandidateCells: 10000, maxMeshingCells: 10000, maxVoxels: 10000 },
  quality: { criticalFeatures: ['Solid box that can be picked at the mesh surface'], requiredViews: ['front'] },
  parts: [{ id: 'piece', pivot: [0, 0, 0], shapes: [{ kind: 'box', min: [-1, -1, -1], max: [1, 1, 1], color: 'cream' }] }],
};
const heavy = {
  ...small, id: 'h30-heavy',
  parts: Array.from({ length: 128 }, (_, i) => {
    const pivot = [i % 8 * 2 - 7, Math.floor(i / 8) * 2 - 15, 0];
    return { id: 'piece' + i, parent: i ? 'piece0' : undefined, pivot,
      shapes: [{ kind: 'box', min: pivot, max: pivot, color: 'cream' }] };
  }),
};

export function sources() {
  const original = readFileSync(new URL('../../examples/character/public/characters/black-gold-knight.json', import.meta.url));
  const knight = modelFixtures(original).variants;
  const owl = readFileSync(new URL('../../examples/character/public/characters/copper-owl.json', import.meta.url), 'utf8');
  const inputs = { small: JSON.stringify(small), heavy: JSON.stringify(heavy), owl };
  const manifest = Object.fromEntries([...Object.entries(inputs), ...knight.map((variant, i) => ['knight-' + i, variant.text])]
    .map(([id, source]) => {
      const compiled = compileCharacterAsset(JSON.parse(source));
      if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
      return [id, { source, hash: hash(source), parts: compiled.asset.recipe.parts.length, graph: compiled.asset.recipe.parts.map(part => [part.id, part.parent ?? null]) }];
    }));
  return { manifest, exactW1Hashes: knight.map(variant => variant.hash), originalHash: hash(original) };
}
