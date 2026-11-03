import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { characterRecipeJsonSchema, createCharacterAuthoringPrompt, loadCharacterRecipe, CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { readChatRecipe } from '../examples/character/src/chat-io.js';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate } from '@voxkera/voxel-babylon';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const prompt = createCharacterAuthoringPrompt('Медная сова с подвижными крыльями');
assert.ok(prompt.includes('Медная сова с подвижными крыльями'));
const schemaText = prompt.split('```json\n')[1]!.split('\n```')[0]!;
assert.deepEqual(JSON.parse(schemaText), characterRecipeJsonSchema(), 'Chat receives the exact current structural schema');
assert.equal(prompt, createCharacterAuthoringPrompt('Медная сова с подвижными крыльями'));
assert.ok(createCharacterAuthoringPrompt().includes('Ask the user'));

const json = readFileSync('examples/character/public/characters/copper-owl.json', 'utf8');
const parsed = readChatRecipe(json);
assert.ok(parsed.ok, JSON.stringify(parsed));
assert.deepEqual(readChatRecipe('```json\n' + json + '\n```'), parsed);
assert.deepEqual(readChatRecipe('```\n' + json + '\n```'), parsed);
assert.equal(readChatRecipe('Here is your asset:\n' + json).ok, false, 'Do not guess JSON inside arbitrary prose');
assert.equal(readChatRecipe('```json\n' + json + '\n```\n```json\n{}\n```').ok, false);
assert.equal(loadCharacterRecipe('```json\n' + json + '\n```').ok, false, 'Core loader remains strict JSON');
const oversized = readChatRecipe(' '.repeat(CHARACTER_LIMITS.jsonChars) + json);
assert.ok(!oversized.ok && oversized.errors[0]?.code === 'InputLimit');
const bad = JSON.parse(json); bad.clips[0].tracks[0].part = 'missing';
const rejected = readChatRecipe(JSON.stringify(bad));
assert.ok(!rejected.ok && rejected.errors.some(issue => issue.code === 'UnknownPart' && issue.path === '/clips/0/tracks/0/part'));
const tooFewVoxels = JSON.parse(json); tooFewVoxels.budget.maxVoxels = 1;
const compileRejected = readChatRecipe(JSON.stringify(tooFewVoxels));
assert.ok(!compileRejected.ok && compileRejected.errors[0]?.code === 'VoxelBudget');
assert.deepEqual(compileCharacterAsset(parsed.asset.recipe), parsed, 'Import/export round trip preserves geometry and metadata');
console.log('PASS chat authoring: current schema, raw/fenced JSON, no prose guessing, bounded input, semantic/compile diagnostics and round trip');

const engine = new NullEngine(), scene = new Scene(engine);
try {
  const counts = () => [scene.meshes.length, scene.geometries.length, scene.materials.length, scene.transformNodes.length];
  const baseline = counts();
  const template = createCharacterAssetTemplate(scene, parsed.asset);
  const actors = Array.from({ length: 100 }, () => template.instantiate());
  const [actor, resting] = actors;
  assert.equal(template.liveInstances, 100);
  assert.equal(scene.geometries.length, parsed.asset.metrics.parts, 'One geometry per part for the whole family');
  actor!.sampleClip('flap', 0.5);
  assert.ok(actor!.parts.get('wingL')!.rotation.z < -1);
  assert.ok(actor!.parts.get('wingR')!.rotation.z > 1);
  assert.equal(resting!.parts.get('wingL')!.rotation.z, 0);
  actor!.play('alert');
  const events = actor!.advance(0.8);
  assert.equal(events.filter(event => event.type === 'marker' && event.id === 'alert').length, 1);
  assert.ok(events.some(event => event.type === 'completed'));

  const sword = readChatRecipe(readFileSync('tests/fixtures/rune-sword.json', 'utf8'));
  assert.ok(sword.ok);
  const swordTemplate = createCharacterAssetTemplate(scene, sword.asset);
  const equipment = swordTemplate.instantiate();
  const socket = actor!.sockets.get('head-top')!, grip = equipment.sockets.get('grip')!;
  actor!.attach('head-top', equipment.root, 3, grip);
  for (const t of [0, 0.25, 0.5, 1, 1.75]) {
    actor!.sampleClip('scan', t);
    socket.computeWorldMatrix(true); grip.computeWorldMatrix(true);
    assert.ok(Vector3.Distance(socket.getAbsolutePosition(), grip.getAbsolutePosition()) < 1e-5, 'Grip follows animated socket');
  }
  template.dispose(); swordTemplate.dispose();
  for (const instance of actors) instance.dispose();
  equipment.dispose();
  assert.deepEqual(counts(), baseline, 'New anatomy and attachment return all scene resources');
} finally { scene.dispose(); engine.dispose(); }
console.log('PASS new nonhumanoid: 100 shared actors, independent wing poses, action marker/completion, animated attachment and disposal');
