import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { RecipeStore } from '../examples/character/src/recipe-store.js';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileEdit } from '../research/geometry/compiler.mjs';

const file = (path: string) => readFileSync(path, 'utf8');
const base = file('tests/fixtures/warden.json');
const edit = file('research/geometry/modifiers/spikes.json');
const initial = await RecipeStore.create(base);
assert(initial.ok);
const { store } = initial,
  original = store.snapshot;
assert.equal(store.geometryBase, base);
const pending = store.applyGeometry(edit, original);
store.cancelPending();
assert.equal((await pending).ok, false);
assert.equal(store.undoCount, 0);
const valid = await store.applyGeometry(edit, original);
assert(valid.ok);
const first = store.snapshot,
  archive = store.geometryFile();
assert(!loadCharacterRecipe(archive).ok);
assert(!loadCharacterRecipe(edit).ok);
assert.deepEqual(JSON.parse(archive), { kind: 'studio-geometry', version: 1, base, edit });
const reopened = await RecipeStore.openGeometry(archive);
assert(reopened.ok);
assert.equal(reopened.store.snapshot.hash, first.hash);
assert.equal(reopened.store.geometryFile(), archive);
const mutated = { ...JSON.parse(archive), base: base + ' ' };
assert(!(await RecipeStore.openGeometry(JSON.stringify(mutated))).ok);
await assert.rejects(RecipeStore.openGeometry(JSON.stringify({ ...mutated, script: 'bad' })));
await assert.rejects(RecipeStore.openGeometry(' '.repeat(6500001)));
const draft = JSON.parse(edit);
draft.parameters[0].value = 100;
assert(!(await store.applyGeometry(JSON.stringify(draft), first)).ok);
assert.equal(store.snapshot, first);
assert.equal(store.undoCount, 1);
draft.parameters[0].value = 17;
const edited = JSON.stringify(draft);
assert((await store.applyGeometry(edited, first)).ok);
const second = store.snapshot;
const direct = await compileEdit(base, edited);
assert(direct.ok);
assert.deepEqual(JSON.parse(second.text), JSON.parse(direct.text));
assert.notEqual(first.hash, second.hash);
assert(!(await store.applyGeometry(edit, first)).ok);
assert(store.undo().ok);
assert.equal(store.snapshot, first);
assert(store.redo().ok);
assert.equal(store.snapshot, second);
assert((await store.apply([{ type: 'set-part-pivot', partId: 'head', value: [0, 1, 2] }])).ok);
assert.equal(store.snapshot.geometry, undefined);
assert.throws(() => store.geometryFile());
assert(store.undo().ok);
assert.equal(store.snapshot, second);
assert((await store.applyGeometry(edited + ' ', second)).ok);
assert.equal(store.snapshot.hash, second.hash);
assert.equal(store.redoCount, 0);
assert(store.undo().ok);
assert.equal(store.snapshot, second);
assert(store.undo().ok);
assert(store.undo().ok);
assert.equal(store.snapshot, original);

const engine = new NullEngine(),
  scene = new Scene(engine);
try {
  const { architecture } = await import('../research/geometry/acceptance/architecture.mjs');
  const result = await architecture(scene);
  assert.equal(result.sceneKit.estimatedTriangles, 120);
} finally {
  scene.dispose();
  engine.dispose();
}
assert.equal(scene.textures.length, 0);
console.log(
  'PASS Studio geometry store, guards, history, source reopen, V1 separation, Building v3 and SceneKit arcade',
);
