import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewEdits } from '../review-edits.mjs';

const [out, game] = process.argv.slice(2);
assert(out, 'Usage: node research/geometry/revolve/review.mjs NEW_DIRECTORY [PATH_OF_BYDLO]');
const local = (file) => fileURLToPath(new URL(file, import.meta.url));
const fixture = local('plinth.json');
const sources = {
  bowl: fixture,
  column: fixture,
  rune: local('../../../tests/fixtures/rune-sword.json'),
};
if (game) sources.pommel = resolve(game, 'assets/characters/knight.json');
reviewEdits(out, import.meta.url, sources);
