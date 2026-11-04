import assert from 'node:assert/strict';
import fs from 'node:fs';
import { sampleCharacterClip } from '@voxkera/voxel-core';
import { RecipeStore } from '../examples/character/src/recipe-store.js';

const loaded = await RecipeStore.create(fs.readFileSync('tests/fixtures/warden.json', 'utf8'));
assert.ok(loaded.ok);
const store = loaded.store, initial = store.snapshot;
const key = (time: number, y = 0) => ({ time, rotation: [0, y, 0], translation: [y, 0, 0] });
const apply = async (...commands: unknown[]) => { const result = await store.apply(commands); assert.ok(result.ok, JSON.stringify(result)); return result; };
const reject = async (...commands: unknown[]) => {
  const before = store.snapshot, count = store.undoCount;
  const result = await store.apply(commands); assert.equal(result.ok, false);
  assert.equal(store.snapshot, before); assert.equal(store.undoCount, count); return result;
};
await apply({ type: 'add-clip', clip: { id: 'inspect', duration: 2, loop: false,
  tracks: [{ part: 'head', interpolation: 'linear', keys: [key(0), key(2, 2)] }] } });
await apply({ type: 'add-key', clipId: 'inspect', partId: 'head', key: key(1, 1) });
let clip = store.snapshot.recipe.clips.at(-1)!;
assert.deepEqual(clip.tracks[0]!.keys.map(k => k.time), [0, 1, 2]);
assert.equal(sampleCharacterClip(clip, .5)[0]!.rotation[1], .5);
await apply({ type: 'set-track', clipId: 'inspect', partId: 'head', part: 'head', interpolation: 'step' });
assert.equal(sampleCharacterClip(store.snapshot.recipe.clips.at(-1)!, .5)[0]!.rotation[1], 0);
await apply({ type: 'set-key', clipId: 'inspect', partId: 'head', keyIndex: 1, key: key(1.5, 1) });
await apply({ type: 'add-track', clipId: 'inspect', track: { part: 'hips', interpolation: 'linear', keys: [key(0)] } });
await apply({ type: 'add-event', clipId: 'inspect', event: { id: 'cue', time: 1.5 } },
  { type: 'add-event', clipId: 'inspect', event: { id: 'cue', time: .5 } });
await apply({ type: 'set-event', clipId: 'inspect', eventIndex: 0, event: { id: 'cue', time: 1.75 } });
assert.deepEqual(store.snapshot.recipe.clips.at(-1)!.events, [{ id: 'cue', time: 1.5 }, { id: 'cue', time: 1.75 }]);
await apply({ type: 'set-clip', clipId: 'inspect', id: 'edited', duration: 3, loop: true });
await apply({ type: 'set-key', clipId: 'edited', partId: 'head', keyIndex: 1, key: key(2.5, 1) });
assert.deepEqual(store.snapshot.recipe.clips.at(-1)!.tracks[0]!.keys.map(k => k.time), [0, 2, 2.5]);
await reject({ type: 'set-clip', clipId: 'edited', id: 'edited', duration: .1, loop: false });
await reject({ type: 'add-key', clipId: 'edited', partId: 'head', key: key(2) }); // duplicate time
await reject({ type: 'set-key', clipId: 'edited', partId: 'head', keyIndex: 0, key: key(NaN) });
await reject({ type: 'set-track', clipId: 'edited', partId: 'head', part: 'missing', interpolation: 'linear' });
await reject({ type: 'set-track', clipId: 'edited', partId: 'head', part: 'hips', interpolation: 'linear' });
await reject({ type: 'set-key', clipId: 'edited', partId: 'head', keyIndex: -1, key: key(0) });
await reject({ type: 'remove-key', clipId: 'edited', partId: 'hips', keyIndex: 0 }); // last key
await reject({ type: 'remove-event', clipId: 'edited', eventIndex: 999 });
await reject({ type: 'add-event', clipId: 'edited', event: { id: 'cue', time: 4 } });
await reject({ type: 'set-key', clipId: 'edited', partId: 'head', keyIndex: 0, key: { ...key(0), eval: 'alert(1)' } });
await reject({ type: 'add-clip', clip: { ...store.snapshot.recipe.clips.at(-1)! } });
await reject({ type: 'add-track', clipId: 'edited', track: { part: 'forearmR', interpolation: 'linear', keys: Array.from({ length: 257 }, (_, i) => key(i / 100)) } });
await reject({ type: 'remove-event', clipId: 'edited', eventIndex: 0 }, { type: 'remove-track', clipId: 'missing', partId: 'head' });
const changed = store.snapshot, count = store.undoCount;
for (let i = 0; i < count; i++) assert.ok(store.undo().ok);
assert.equal(store.snapshot.hash, initial.hash);
for (let i = 0; i < count; i++) assert.ok(store.redo().ok);
assert.equal(store.snapshot.hash, changed.hash);
const reopened = await RecipeStore.create(changed.text); assert.ok(reopened.ok);
assert.equal(reopened.store.snapshot.hash, changed.hash);
const stale = await store.apply([{ type: 'remove-clip', clipId: 'edited' }], initial.hash);
assert.ok(!stale.ok && stale.errors[0]!.code === 'SourceConflict');
await apply({ type: 'remove-key', clipId: 'edited', partId: 'head', keyIndex: 1 },
  { type: 'remove-event', clipId: 'edited', eventIndex: 0 }, { type: 'remove-event', clipId: 'edited', eventIndex: 0 });
await apply({ type: 'remove-track', clipId: 'edited', partId: 'hips' });
await reject({ type: 'remove-track', clipId: 'edited', partId: 'head' }); // last track
await apply({ type: 'remove-clip', clipId: 'edited' });
assert.deepEqual(store.snapshot.recipe.clips, initial.recipe.clips);
// Commands are caller-owned data, including nested clips introduced earlier in a batch.
const callerClip = { id: 'caller', duration: 2, loop: false,
  tracks: [{ part: 'head', interpolation: 'linear', keys: [key(0), key(2)] }] };
const callerBefore = structuredClone(callerClip);
await apply({ type: 'add-clip', clip: callerClip }, { type: 'add-key', clipId: 'caller', partId: 'head', key: key(1) });
assert.deepEqual(callerClip, callerBefore, 'Transaction must not mutate command payloads');
console.log('PASS animation source editor: CRUD, retiming, linear/step poses, duplicate event IDs, atomic invalid/budget/conflict rejection, undo/redo and round-trip');
