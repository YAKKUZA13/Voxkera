import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RecipeStore } from '../examples/character/src/recipe-store.js';
const text = fs.readFileSync('tests/fixtures/warden.json', 'utf8');
const initial = JSON.parse(text);
const create = async () => { const result = await RecipeStore.create(text); assert.ok(result.ok); return result.store; };
let seed = 12345;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 0x100000000);
for (let sequence = 0; sequence < 100; sequence++) {
  const store = await create(), baseline = store.snapshot;
  for (let edit = 0; edit < 5; edit++) {
    const part = initial.parts[Math.floor(random() * initial.parts.length)];
    const result = await store.apply([{ type: 'set-part-pivot', partId: part.id, value: [random() * 4, random() * 4, random() * 4] }]);
    assert.ok(result.ok, JSON.stringify(result));
  }
  const changed = store.snapshot;
  for (let edit = 0; edit < 5; edit++) assert.ok(store.undo().ok);
  assert.equal(store.snapshot.hash, baseline.hash); assert.deepEqual(store.snapshot.recipe, baseline.recipe);
  for (let edit = 0; edit < 5; edit++) assert.ok(store.redo().ok);
  assert.equal(store.snapshot.hash, changed.hash);
  const reopened = await RecipeStore.create(store.snapshot.text); assert.ok(reopened.ok);
  assert.equal(reopened.store.snapshot.hash, changed.hash, 'Export/reimport preserves source');
}
const store = await create(), original = store.snapshot;
assert.throws(() => { store.snapshot.recipe.parts[0]!.pivot[0] = 999; }, TypeError, 'Snapshots are actually immutable');
const invalid = await store.apply([{ type: 'set-part-pivot', partId: initial.parts[0].id, value: [999, 0, 0] }]);
assert.equal(invalid.ok, false); assert.equal(store.snapshot.hash, original.hash);
const batch = await store.apply([
  { type: 'set-part-pivot', partId: initial.parts[0].id, value: [1, 2, 3] },
  { type: 'set-socket-position', socketId: 'missing', value: [1, 2, 3] },
]);
assert.equal(batch.ok, false); assert.equal(store.snapshot.hash, original.hash, 'Invalid batch rejects atomically');
const stale = await store.apply([{ type: 'set-part-pivot', partId: initial.parts[0].id, value: [1, 2, 3] }], '0'.repeat(64));
assert.ok(!stale.ok && stale.errors[0]?.code === 'SourceConflict');
const concurrent = await Promise.all([store.apply([{ type: 'set-part-pivot', partId: initial.parts[0].id, value: [1, 2, 3] }]),
  store.apply([{ type: 'set-part-pivot', partId: initial.parts[0].id, value: [3, 2, 1] }])]);
assert.equal(concurrent.filter(r => r.ok).length, 1, 'Concurrent edits cannot overwrite a newer commit');
const pending = store.apply([{ type: 'set-part-pivot', partId: initial.parts[0].id, value: [2, 2, 2] }]);
const beforeCancel = store.snapshot.hash; store.cancelPending();
assert.equal((await pending).ok, false); assert.equal(store.snapshot.hash, beforeCancel);
assert.equal((await store.apply([{ type: 'eval', code: 'process.exit(99)' }])).ok, false);
console.log('PASS recipe store: 100 randomized edit/undo/redo/reimport sequences, immutable source, atomic rejection, stale/conflicting/cancelled edits');
