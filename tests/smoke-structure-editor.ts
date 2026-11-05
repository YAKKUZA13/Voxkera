import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetRig } from '@voxkera/voxel-babylon';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { RecipeStore } from '../examples/character/src/recipe-store.js';
import { partRemoval } from '../examples/character/src/structure-edits.js';
import { ReviewProject } from '../examples/character/src/review-project.js';

const text = fs.readFileSync('examples/character/public/characters/copper-owl.json', 'utf8');
const loaded = await RecipeStore.create(text); assert.ok(loaded.ok);
const store = loaded.store, initial = store.snapshot;
const project = ReviewProject.create(initial);
project.setIssue({ id: 'head-note', partId: 'head', path: '/parts/1/pivot', message: 'Review this joint', status: 'open' });
project.setIssue({ id: 'wing-note', partId: 'wingR', path: '/clips/1/tracks/1/keys/0/rotation', message: 'Review this track', status: 'open' });
const apply = async (...commands: unknown[]) => { const r = await store.apply(commands); assert.ok(r.ok, JSON.stringify(r)); return r; };
const reject = async (...commands: unknown[]) => {
  const before = store.snapshot, history = store.undoCount; const r = await store.apply(commands);
  assert.equal(r.ok, false); assert.equal(store.snapshot, before); assert.equal(store.undoCount, history); return r;
};
await reject({ type: 'remove-part', partId: 'head', cascade: false });
await reject({ type: 'rename-part', partId: 'head', id: 'body' });
await reject({ type: 'rename-part', partId: 'head', id: 'bad/id' });
await reject({ type: 'rename-socket', socketId: 'head-top', id: 'chest-effect' });
await reject({ type: 'remove-part', partId: 'head', cascade: 'yes' });
await reject({ type: 'set-part-parent', partId: 'body', parentId: 'head' });
await reject({ type: 'set-socket-owner', socketId: 'head-top', partId: 'missing' });
await reject({ type: 'add-part', part: { id: 'head', parent: 'body', pivot: [0, 0, 0], shapes: [] } });
await reject({ type: 'add-socket', socket: { id: 'custom', part: 'head', position: [999, 0, 0] } });
await reject({ type: 'rename-part', partId: 'head', id: 'face' }, { type: 'remove-socket', socketId: 'missing' });
const renamed = await apply({ type: 'rename-part', partId: 'head', id: 'face' }, { type: 'rename-socket', socketId: 'head-top', id: 'crown' });
project.syncSource(renamed.snapshot, 'source', 'Rename head and point', renamed.selection);
assert.equal(project.snapshot.issues[0]!.partId, 'face'); assert.equal(project.snapshot.issues[0]!.path, '/parts/1/pivot');
assert.deepEqual(renamed.selection, { parts: [['head', 'face']], sockets: [['head-top', 'crown']] });
assert.equal(store.snapshot.recipe.sockets[0]!.part, 'face');
assert.ok(store.snapshot.recipe.clips.filter(c => c.id !== 'flap').every(c => c.tracks[0]!.part === 'face'));
const undo = store.undo(); assert.ok(undo.ok); assert.equal(store.snapshot.hash, initial.hash);
assert.deepEqual(undo.selection, { parts: [['face', 'head']], sockets: [['crown', 'head-top']] });
const redo = store.redo(); assert.ok(redo.ok); assert.equal(store.snapshot.hash, renamed.snapshot.hash);

const engine = new NullEngine(), scene = new Scene(engine);
try {
  const original = createCharacterAssetRig(scene, loaded.asset), renamedRig = createCharacterAssetRig(scene, renamed.asset);
  const matrix = (node: NonNullable<ReturnType<typeof original.parts.get>>) => { node.computeWorldMatrix(true); return Array.from(node.getWorldMatrix().m); };
  const near = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) < 1e-6));
  for (const clip of initial.recipe.clips) for (const fraction of [0, .25, .5, .75, 1]) {
    original.sampleClip(clip.id, clip.duration * fraction); renamedRig.sampleClip(clip.id, clip.duration * fraction);
    for (const [id, node] of original.parts) near(matrix(node), matrix(renamedRig.parts.get(id === 'head' ? 'face' : id)!));
    near(matrix(original.sockets.get('head-top')!), matrix(renamedRig.sockets.get('crown')!));
  }
  original.stop(); renamedRig.stop();
  const baseline = matrix(renamedRig.sockets.get('crown')!);
  const retarget = await apply({ type: 'set-part-parent', partId: 'face', parentId: 'wingL' }, { type: 'set-socket-owner', socketId: 'crown', partId: 'body' });
  const changedRig = createCharacterAssetRig(scene, retarget.asset);
  near(baseline, matrix(changedRig.sockets.get('crown')!));
  near(matrix(renamedRig.parts.get('face')!), matrix(changedRig.parts.get('face')!));
  changedRig.sampleClip('flap', .5); renamedRig.sampleClip('flap', .5);
  assert.ok(matrix(changedRig.parts.get('face')!).some((v, i) => Math.abs(v - matrix(renamedRig.parts.get('face')!)[i]!) > .01), 'Reparented part explicitly inherits new parent animation');
  changedRig.dispose(); original.dispose(); renamedRig.dispose();
  assert.equal(scene.meshes.length, 0); assert.equal(scene.transformNodes.length, 0); assert.equal(scene.materials.length, 0);
} finally { scene.dispose(); engine.dispose(); }
// Empty parts are valid semantic groups. Compound renames remain reversible, including swaps.
await apply({ type: 'add-part', part: { id: 'helper', parent: 'body', pivot: [1, 2, 3], shapes: [] } },
  { type: 'add-socket', socket: { id: 'helper-point', part: 'helper', position: [1, 2, 3] } });
await reject({ type: 'remove-part', partId: 'helper', cascade: false });
await apply({ type: 'remove-socket', socketId: 'helper-point' }, { type: 'remove-part', partId: 'helper', cascade: false });
const removal = partRemoval(store.snapshot.recipe, 'wingL');
assert.equal(removal.ids.size, 2); assert.equal(removal.tracks, 3); assert.equal(removal.clips, 2);
await apply({ type: 'remove-part', partId: 'wingL', cascade: true });
project.syncSource(store.snapshot, 'source', 'Delete branch');
assert.equal(project.snapshot.issues[0]!.path, null, 'Deleted issue target must not navigate to the next array element');
assert.equal(project.snapshot.issues[1]!.path, '/clips/0/tracks/0/keys/0/rotation', 'Surviving issue tracks are rebased by clip/part identity');
assert.ok(!store.snapshot.recipe.parts.some(p => ['wingL', 'face'].includes(p.id)));
assert.deepEqual(store.snapshot.recipe.clips.map(c => c.id), ['flap']);
assert.deepEqual(store.snapshot.recipe.clips[0]!.tracks.map(t => t.part), ['wingR']);
await reject({ type: 'remove-part', partId: 'body', cascade: true });
const beforeSwap = store.snapshot;
const swapped = await apply({ type: 'rename-part', partId: 'footL', id: 'temporary' }, { type: 'rename-part', partId: 'footR', id: 'footL' }, { type: 'rename-part', partId: 'temporary', id: 'footR' });
assert.deepEqual(swapped.selection.parts, [['footL', 'footR'], ['footR', 'footL']]);
assert.ok(store.undo().ok); assert.equal(store.snapshot.hash, beforeSwap.hash); assert.ok(store.redo().ok);
const reopened = await RecipeStore.create(store.snapshot.text); assert.ok(reopened.ok); assert.equal(reopened.store.snapshot.hash, store.snapshot.hash);
const stale = await store.apply([{ type: 'remove-socket', socketId: 'crown' }], initial.hash); assert.ok(!stale.ok && stale.errors[0]!.code === 'SourceConflict');
const maximal = structuredClone(initial.recipe); while (maximal.parts.length < 128) maximal.parts.push({ id: `part${maximal.parts.length}`, parent: 'body', pivot: [0, 0, 0], shapes: [] });
const maxStore = await RecipeStore.create(JSON.stringify(maximal)); assert.ok(maxStore.ok);
assert.equal((await maxStore.store.apply([{ type: 'add-part', part: { id: 'overflow', parent: 'body', pivot: [0, 0, 0], shapes: [] } }])).ok, false);
while (maximal.sockets.length < 128) maximal.sockets.push({ id: `socket${maximal.sockets.length}`, part: 'body', position: [0, 0, 0] });
const maxPoints = await RecipeStore.create(JSON.stringify(maximal)); assert.ok(maxPoints.ok);
assert.equal((await maxPoints.store.apply([{ type: 'add-socket', socket: { id: 'overflow', part: 'body', position: [0, 0, 0] } }])).ok, false);
await reject({ type: 'add-part', part: { id: 'injected', parent: 'body', pivot: [0, 0, 0], shapes: [], script: 'alert(1)' } });
await reject({ type: 'remove-socket', socketId: 'crown', extra: true });
const rootRename = await apply({ type: 'rename-part', partId: 'body', id: 'constructor' });
assert.ok(rootRename.snapshot.recipe.parts.filter(p => p.parent).every(p => p.parent !== 'body'));
assert.ok(store.undo().ok);
assert.ok(compileCharacterAsset(store.snapshot.recipe).ok);
console.log('PASS structure editor: guarded CRUD/cascade, immutable atomic history, compound rename selection, all-clip world transforms, rest-preserving reparent/owner changes, lifecycle and round-trip');
