import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { reviewEdits } from '../review-edits.mjs';
import { compileEdit } from '../compiler.mjs';

const [out, game] = process.argv.slice(2);
assert(out, 'Usage: node research/geometry/modifiers/review.mjs NEW_DIRECTORY [PATH_OF_BYDLO]');
const local = (file) => fileURLToPath(new URL(file, import.meta.url));
const sources = {
  spikes: local('../../../tests/fixtures/warden.json'),
  ribs: local('../revolve/plinth.json'),
  arcade: local('../revolve/plinth.json'),
};
if (game) {
  sources.knight = resolve(game, 'assets/characters/knight.json');
  const rejected = await compileEdit(
    readFileSync(sources.knight, 'utf8'),
    readFileSync(local('full-pauldron.json'), 'utf8'),
  );
  assert.deepEqual(
    rejected.errors.map((e) => [e.code, e.value, e.limit]),
    [['ShapeBudget', 70, 64]],
  );
}
reviewEdits(out, import.meta.url, sources);
