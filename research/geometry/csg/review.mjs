import { readFileSync } from 'node:fs';
import { checkOpening } from './openings.mjs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewEdits } from '../review-edits.mjs';

const [out, game] = process.argv.slice(2);
assert(out, 'Usage: node research/geometry/csg/review.mjs NEW_DIRECTORY [PATH_OF_BYDLO]');
const local = (file) => fileURLToPath(new URL(file, import.meta.url));
const sources = {
  helmet: local('../../../tests/fixtures/warden.json'),
  arch: local('../revolve/plinth.json'),
};
if (game) sources.knight = resolve(game, 'assets/characters/knight.json');
reviewEdits(out, import.meta.url, sources);
for (const name of Object.keys(sources)) {
  const rays = checkOpening(name, readFileSync(resolve(out, name + '.json'), 'utf8'));
  console.log(name, rays, 'clear through-rays');
}
