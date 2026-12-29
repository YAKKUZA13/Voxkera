import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { rigidDesignLeaves } from '../ai-native/design/compile.mjs';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
export function fixture(file, reportPath) {
  const text = readFileSync(file);
  const recipe = JSON.parse(text);
  const sha256 = createHash('sha256').update(text).digest('hex');
  const meta = reportPath && read(reportPath);
  if (meta) assert.equal(meta.recipeSha256, sha256, 'Mismatched design report');
  // This experiment has no procedural poses, equipment swaps or part picking.
  // For non-design files the test host explicitly declares all leaves eligible
  // for inspection. The runtime must still reject animated or unsafe parts.
  const parents = new Set(recipe.parts.map((p) => p.parent));
  const leaves = meta
    ? rigidDesignLeaves(meta.report)
    : recipe.parts.filter((p) => p.parent && !parents.has(p.id)).map((p) => p.id);
  return { file, sha256, recipe, leaves };
}
export function bosses(game) {
  const fixtures = {};
  for (const [n, name] of [
    [5, 'slender'],
    [6, 'waist'],
  ]) {
    const folder = 'research/ai-native/design-v2/combined/' + name + '-check';
    fixtures[n + '-V2'] = fixture(folder + '/review/recipe.json', folder + '/result.json');
    fixtures[n + '-Astra'] = fixture('research/ai-native/boss-lab/' + n + '-astra/first.json');
  }
  fixtures['frost-warden'] = fixture(resolve(game, 'assets/characters/frost-warden.json'));
  return fixtures;
}
