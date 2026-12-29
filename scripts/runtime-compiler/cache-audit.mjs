// Cross-check entire prepared geometry against the synchronous authoring path.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import {
  compileCharacterAsset,
  createCharacterAssetTemplate,
  createCharacterLodTemplate,
  createRigidCharacterTemplate,
  createRuntimeModelPipeline,
  createRuntimeModelCache,
  getCharacterTemplateFootprint,
} from '@voxkera/voxel-babylon';
import { fixture, bosses } from './fixtures.mjs';

const game = process.env.ARPG_ROOT;
assert(
  game && process.argv[2],
  'Usage: ARPG_ROOT=... node scripts/runtime-compiler/cache-audit.mjs NEW_REPORT.json',
);
Object.assign(globalThis, {
  requestAnimationFrame: (cb) => setTimeout(() => cb(performance.now()), 0),
  cancelAnimationFrame: clearTimeout,
});
const inputs = bosses(game);
const folder = join(game, 'assets/characters');
for (const file of readdirSync(folder)
  .filter((f) => f.endsWith('.json'))
  .sort())
  inputs[file.slice(0, -5)] = fixture(join(folder, file));
const engine = new NullEngine();
const scene = new Scene(engine);
const resources = () =>
  [
    scene.meshes,
    scene.geometries,
    scene.materials,
    scene.multiMaterials,
    scene.transformNodes,
    scene.textures,
  ].map((list) => list.length);
const empty = resources();
const cache = createRuntimeModelCache({ maxBytes: 32 << 20, maxEntries: 6 });
const pipe = createRuntimeModelPipeline(scene, { maxModelBytes: 16 << 20, cache, frameBudgetMs: 8 });
function fingerprint(template, recipe) {
  const actor = template.instantiate(),
    hash = createHash('sha256');
  try {
    hash.update(JSON.stringify([template.metadata, template.paletteIds]));
    for (const m of actor.root.getChildMeshes()) {
      hash.update(
        JSON.stringify([
          m.name,
          m.parent.name,
          m.isEnabled(),
          m.subMeshes.map((s) => [s.materialIndex, s.indexStart, s.indexCount]),
        ]),
      );
      for (const k of ['position', 'normal', 'color'])
        hash.update(new Float32Array(m.getVerticesData(k)));
      hash.update(new Uint32Array(m.getIndices()));
    }
    for (const c of recipe.clips) {
      actor.sampleClip(c.id, c.duration * 0.5);
      for (const [id, node] of [...actor.sockets, ...actor.parts])
        hash.update(id).update(new Float32Array(node.computeWorldMatrix(true).asArray()));
    }
    return { sha256: hash.digest('hex'), bytes: getCharacterTemplateFootprint(template).geometryBytes };
  } finally {
    template.dispose();
    actor.dispose();
    assert.deepEqual(resources(), empty);
  }
}
const rows = [];
for (const [name, { file, sha256, recipe, leaves }] of Object.entries(inputs)) {
  const raw = readFileSync(file);
  const compiled = compileCharacterAsset(recipe);
  assert(compiled.ok, name);
  for (const geometry of [undefined, { kind: 'rigid', leaves }, { kind: 'lod' }]) {
    const opts = { compactMaterials: !!geometry };
    const direct =
      geometry?.kind === 'lod'
        ? createCharacterLodTemplate(scene, compiled.asset, opts)
        : geometry
          ? createRigidCharacterTemplate(scene, compiled.asset, leaves, opts)
          : { template: createCharacterAssetTemplate(scene, compiled.asset) };
    const expected = fingerprint(direct.template, recipe);
    const request = {
      geometry,
      template: opts,
      roles: { clips: recipe.clips.map((c) => c.id), sockets: recipe.sockets.map((s) => s.id) },
    };
    const row = { name, mode: geometry?.kind ?? 'base', source: sha256, ...expected };
    for (const state of ['miss', 'hit']) {
      const result = await pipe.create(raw, request);
      assert.equal(result.timings.cache, state);
      if (geometry) assert.deepEqual(result.lod ?? result.rigid, direct.report);
      assert.deepEqual(
        fingerprint(result.template, recipe),
        expected,
        name + ' ' + row.mode + ' ' + state,
      );
      assert.equal(pipe.status().reservedBytes, 0);
      row.packetBytes = result.timings.outputBytes;
    }
    rows.push(row);
  }
}
const stats = cache.status();
assert(stats.peakBytes <= 32 << 20);
cache.clear();
assert.equal(cache.status().bytes, 0);
pipe.dispose();
scene.dispose();
engine.dispose();
writeFileSync(process.argv[2], JSON.stringify({ stats, rows }, null, 2) + '\n', { flag: 'wx' });
console.log('PASS', rows.length, 'direct/miss/hit comparisons', stats);
