import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetRig } from '@voxkera/voxel-babylon';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { RecipeStore } from '../examples/character/src/recipe-store.js';
const input = JSON.parse(fs.readFileSync('examples/character/public/characters/copper-owl.json', 'utf8'));
input.parts.push({ id: 'crest', parent: 'head', pivot: [0, 15, 0], shapes: [{ kind: 'box', min: [0, 15, 0], max: [0, 15, 0], color: 'copper' }] });
const loaded = await RecipeStore.create(JSON.stringify(input)); assert.ok(loaded.ok); const store = loaded.store, initial = store.snapshot;
const apply = async (...commands: unknown[]) => { const r = await store.apply(commands); assert.ok(r.ok, JSON.stringify(r)); return r; };
const reject = async (...commands: unknown[]) => { const before = store.snapshot, n = store.undoCount; const r = await store.apply(commands); assert.equal(r.ok, false, JSON.stringify(commands)); assert.equal(store.snapshot, before); assert.equal(store.undoCount, n); return r; };
const split = { type: 'split-part', partId: 'head', id: 'head-shell', shapeIndices: input.parts.find((p: any) => p.id === 'head').shapes.map((_: unknown, i: number) => i), socketIds: ['head-top'], childIds: ['crest'], pivot: [1, 11, 0] };
await reject({ ...split, shapeIndices: [0, 0] }); await reject({ ...split, id: 'body' }); await reject({ ...split, socketIds: ['chest-effect'] });
await reject({ ...split, childIds: ['body'] }); await reject({ ...split, pivot: [999, 0, 0] });
await reject({ ...split, shapeIndices: [4] }); // Ear tuft cells overlap the head's base ellipsoid.
const separated = await apply(split); assert.equal(store.snapshot.recipe.parts.find(p => p.id === 'head')!.shapes.length, 0);
assert.equal(store.snapshot.recipe.parts.find(p => p.id === 'head-shell')!.shapes.length, split.shapeIndices.length);
assert.equal(store.snapshot.recipe.sockets[0]!.part, 'head-shell');
assert.equal(store.snapshot.recipe.parts.find(p => p.id === 'crest')!.parent, 'head-shell');
assert.deepEqual(store.snapshot.recipe.clips, initial.recipe.clips, 'Motion stays on the original joint');
const engine = new NullEngine(), scene = new Scene(engine);
function checkPoses(before: typeof initial.recipe, after: typeof initial.recipe) {
  const a = compileCharacterAsset(before), b = compileCharacterAsset(after); assert.ok(a.ok && b.ok);
  const left = createCharacterAssetRig(scene, a.asset), right = createCharacterAssetRig(scene, b.asset);
  const worldCells = (asset: typeof a.asset, rig: typeof left) => {
    const points: string[] = [];
    const visit = (node: typeof asset.character.root) => { const part = rig.parts.get(node.name)!; part.computeWorldMatrix(true);
      for (const cell of node.voxels) { const v = Vector3.TransformCoordinates(new Vector3(cell.x - node.pivot[0]!, cell.y - node.pivot[1]!, cell.z - node.pivot[2]!), part.getWorldMatrix()); points.push([...v.asArray().map(v => v.toFixed(5)), cell.material].join(',')); } node.children.forEach(visit); };
    visit(asset.character.root); return points.sort();
  };
  try {
    for (const clip of before.clips) for (const f of [0, .13, .25, .5, .75, .91, 1]) {
      left.sampleClip(clip.id, f * clip.duration); right.sampleClip(clip.id, f * clip.duration);
      assert.deepEqual(worldCells(a.asset, left), worldCells(b.asset, right), `${clip.id}@${f}: voxel/material world placement preserved`);
      for (const [id, socket] of left.sockets) { socket.computeWorldMatrix(true); const other = right.sockets.get(id)!; other.computeWorldMatrix(true); assert.ok(socket.getAbsolutePosition().subtract(other.getAbsolutePosition()).length() < 1e-6); }
    }
  } finally { left.dispose(); right.dispose(); }
}
try {
  checkPoses(initial.recipe, separated.snapshot.recipe);
  const merged = await apply({ type: 'merge-parts', partId: 'head-shell', targetId: 'head' }); checkPoses(initial.recipe, merged.snapshot.recipe);
  assert.equal(merged.snapshot.recipe.parts.find(p => p.id === 'crest')!.parent, 'head');
  await reject({ type: 'merge-parts', partId: 'head', targetId: 'body' }); // Independent head animation.
  await reject({ type: 'merge-parts', partId: 'body', targetId: 'head' });
  const reopen = await RecipeStore.create(store.snapshot.text); assert.ok(reopen.ok); assert.equal(reopen.store.snapshot.hash, store.snapshot.hash);
  const latest = store.snapshot.hash, count = store.undoCount; for (let i = 0; i < count; i++) assert.ok(store.undo().ok); assert.equal(store.snapshot.hash, initial.hash); for (let i = 0; i < count; i++) assert.ok(store.redo().ok); assert.equal(store.snapshot.hash, latest);
  const stale = await store.apply([split], separated.snapshot.hash); assert.ok(!stale.ok && stale.errors[0]!.code === 'SourceConflict');
  // Compatible animated siblings at the same pivot; track/event semantics stay intact.
  const sibling = structuredClone(initial.recipe), head = sibling.parts.find(p => p.id === 'head')!;
  sibling.parts.push({ id: 'sibling', parent: head.parent!, pivot: [...head.pivot], shapes: [{ kind: 'box', min: [0, 20, 0], max: [0, 20, 0], color: 'copper' }] });
  for (const clip of sibling.clips) { const t = clip.tracks.find(t => t.part === 'head'); if (t) clip.tracks.push({ ...structuredClone(t), part: 'sibling' }); }
  const s = await RecipeStore.create(JSON.stringify(sibling)); assert.ok(s.ok);
  const m = await s.store.apply([{ type: 'merge-parts', partId: 'sibling', targetId: 'head' }]); assert.ok(m.ok); checkPoses(sibling, m.snapshot.recipe);
  assert.deepEqual(m.snapshot.recipe.clips.map(c => c.events), sibling.clips.map(c => c.events));
  assert.equal(scene.meshes.length, 0); assert.equal(scene.transformNodes.length, 0);
} finally { scene.dispose(); engine.dispose(); }
console.log('PASS split/merge: exact world voxel/material/socket poses, moved children/points, compatible sibling animation, atomic overlap/independent-motion/conflict rejection and history');
