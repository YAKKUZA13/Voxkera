import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reviewEdits } from '../review-edits.mjs';

const [out, game] = process.argv.slice(2);
assert(out, 'Usage: node research/geometry/loft/review.mjs NEW_DIRECTORY [PATH_OF_BYDLO]');
const local = (file) => fileURLToPath(new URL(file, import.meta.url));

const sources = {
  bracer: local('../../../tests/fixtures/warden.json'),
  shell: local('../../../tests/fixtures/lantern-beetle.json'),
  blade: local('../../../tests/fixtures/rune-sword.json'),
};
if (game) sources.knight = resolve(game, 'assets/characters/knight.json');
reviewEdits(out, import.meta.url, sources);
