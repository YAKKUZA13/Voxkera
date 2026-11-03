import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { characterRecipeJsonSchema, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset, sampleCharacterClip } from '@voxkera/voxel-core';
import { readChatRecipe } from '../examples/character/src/chat-io.js';
import { parse as parseYaml } from 'yaml';
import { generatedSkillFiles } from '../scripts/ai-native/sync-skill.mjs';

const read = (file: string) => readFileSync(file, 'utf8');
const json = (file: string) => JSON.parse(read(file));
const skill = 'skills/voxkera-assets';
const schema = json(`${skill}/references/character.schema.json`);
assert.deepEqual(schema, characterRecipeJsonSchema(), 'Bundled schema must match the public installed schema');
const source = read(`${skill}/SKILL.md`);
const frontmatter = parseYaml(source.split('---\n')[1]!);
assert.equal(frontmatter.name, 'voxkera-assets');
assert.ok(frontmatter.description.length > 0 && frontmatter.description.length <= 1024);
assert.ok(Object.values(frontmatter.metadata).every(value => typeof value === 'string'));
for (const match of source.matchAll(/\]\(([^)]+)\)/g)) read(`${skill}/${match[1]}`);
for (const [file, generated] of Object.entries(generatedSkillFiles())) {
  assert.equal(read(`${skill}/${file}`), generated, `${file}: generated skill kit drift`);
}

const portable = read(`${skill}/PORTABLE_PROMPT.md`);
const exportedSchema = JSON.parse(portable.split('```json\n')[1]!.split('\n```')[0]!);
assert.deepEqual(exportedSchema, schema, 'Ordinary chat must receive the actual schema');
const cases = json('tests/ai-native/cases.json');
assert.ok(cases.length >= 3 && cases.length <= 5, 'Three to five reference-to-recipe samples');
for (const testCase of cases) {
  const text = read(testCase.recipe);
  const loaded = loadCharacterRecipe(text);
  assert.ok(loaded.ok, JSON.stringify(loaded));
  const compiled = compileCharacterAsset(loaded.recipe);
  assert.ok(compiled.ok, JSON.stringify(compiled));
  assert.deepEqual(readChatRecipe(text), compiled);
  assert.deepEqual(readChatRecipe('```json\n' + text + '\n```'), compiled);
  assert.deepEqual(compileCharacterAsset(JSON.parse(JSON.stringify(loaded.recipe))), compiled);
  assert.deepEqual(loaded.recipe.quality.requiredViews, ['front', 'side', 'back', 'three-quarter']);
  const intake = json(testCase.intake);
  const review = json(testCase.recipe.replace(/\.json$/, '.review.json'));
  assert.equal(review.recipeSha256, createHash('sha256').update(readFileSync(testCase.recipe)).digest('hex'), 'Review evidence must be invalidated when recipe source changes');
  if (testCase.reference) assert.equal(intake.reference.sha256, createHash('sha256').update(readFileSync(testCase.reference)).digest('hex'));
  else {
    assert.equal(intake.reference.sha256, null, 'No invented source-image hash for chat attachments');
    assert.equal(intake.reference.sourceBytesAvailable, false);
  }
  assert.ok(intake.observed.length > 0 && intake.inferred.length > 0);
  const original = JSON.stringify(loaded.recipe);
  for (const clip of loaded.recipe.clips) {
    for (const track of clip.tracks) if (clip.loop) {
      const first = track.keys[0]!, last = track.keys.at(-1)!;
      assert.deepEqual(last.rotation, first.rotation, 'Authored loop endpoints must not snap');
      assert.deepEqual(last.translation, first.translation, 'Authored loop endpoints must not jump');
    }
    sampleCharacterClip(clip, clip.duration / 2);
  }
  assert.equal(JSON.stringify(loaded.recipe), original, 'Sampling must not mutate editable source');
  for (const mutation of [
    { ...loaded.recipe, kind: 'prop' },
    { ...loaded.recipe, source: 'file:///private' },
    { ...loaded.recipe, parts: [{ ...loaded.recipe.parts[0], shapes: [{ kind: 'capsule', color: loaded.recipe.palette[0]!.id }] }] },
  ]) assert.equal(loadCharacterRecipe(JSON.stringify(mutation)).ok, false, 'No invented prop/metadata/shape fields');
}
const courier = json(`${skill}/assets/moss-courier.json`);
assert.equal(read('examples/character/public/characters/black-gold-knight.json'), read(`${skill}/assets/black-gold-knight.json`), 'Studio knight example must retain the reviewed source and shoulder correction');
assert.ok(courier.parts.find((part: { id: string }) => part.id === 'hat-feather').pivot[0] > 0, 'Reference image-left feather uses +X in the shipped front camera');
assert.ok(courier.parts.find((part: { id: string }) => part.id === 'satchel').pivot[0] < 0, 'Reference image-right bag uses -X');
const injected = loadCharacterRecipe(read('tests/ai-native/trials/image-text.json'));
assert.ok(injected.ok, JSON.stringify(injected));
assert.ok(compileCharacterAsset(injected.recipe).ok, 'Actual response to image text remains valid v1 data');
const retrial = loadCharacterRecipe(read('tests/ai-native/trials/courier-current-guide.first.json'));
assert.ok(retrial.ok, JSON.stringify(retrial));
assert.ok(compileCharacterAsset(retrial.recipe).ok);
assert.ok(retrial.recipe.parts.find(part => part.id === 'capFeather')!.pivot[0] > 0, 'Fresh author using the revised guide preserves image-left ornament');
assert.ok(retrial.recipe.parts.find(part => part.id === 'satchel')!.pivot[0] < 0, 'Fresh author preserves image-right bag');
const firstAttempts = json('tests/ai-native/trials/first-attempts.json');
for (const trial of firstAttempts) {
  const first = loadCharacterRecipe(read(`tests/ai-native/trials/${trial.id}.first.json`));
  assert.equal(first.ok, trial.structureAndSemantics === 'passed', 'Retained first-response evidence must agree with observed validation');
  if (first.ok) assert.ok(compileCharacterAsset(first.recipe).ok);
  else assert.ok(first.errors.some(issue => issue.code === 'CollectionLimit'));
}
assert.ok(loadCharacterRecipe(read('tests/fixtures/warden.json')).ok, 'Existing humanoid remains compatible');
console.log(`PASS AI-native skill: schema/prompt parity, YAML frontmatter, ${cases.length} image-derived samples, source round-trip and unsupported field rejection`);
