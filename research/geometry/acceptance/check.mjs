import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { createCharacterAssetTemplate } from '@voxkera/voxel-babylon';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { RecipeStore } from '../../../examples/character/src/recipe-store.ts';
import { architecture, resources, hash } from './architecture.mjs';
import { bindEdit, compileEdit } from '../compiler.mjs';
import { decodePng } from '../../../scripts/png-visual-gate.cjs';
const [game, combat, out] = process.argv.slice(2);
assert(out, 'node --import tsx research/geometry/acceptance/check.mjs GAME CAPTURES NEW_REPORT');
const root = join(game, 'assets/characters'),
  files = readdirSync(root)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(root, f));
assert.equal(files.length, 18);
files.push(...[5, 6].map((n) => 'research/ai-native/boss-lab/' + n + '-astra/first.json'));
const report = { characters: [], combat: [] };
const engine = new NullEngine(),
  scene = new Scene(engine);
try {
  const before = resources(scene);
  for (const file of files) {
    const text = readFileSync(file, 'utf8'),
      raw = JSON.parse(text);
    const bound = await bindEdit(text, { part: raw.parts[0].id, start: 0, count: 1 });
    assert(bound.ok, file);
    const result = await compileEdit(text, JSON.stringify(bound.edit));
    assert(result.ok && result.text === text && result.report.unchanged, file);
    const initial = await RecipeStore.create(text);
    assert(initial.ok, file);
    const reopened = await RecipeStore.create(initial.store.snapshot.text);
    assert(reopened.ok, file);
    assert.equal(reopened.store.snapshot.hash, initial.store.snapshot.hash);
    assert.deepEqual(JSON.parse(initial.store.snapshot.text), JSON.parse(JSON.stringify(raw)));
    const compiled = compileCharacterAssetText(text);
    assert(compiled.ok);
    assert.deepEqual(reopened.asset.metrics, compiled.asset.metrics);
    const template = createCharacterAssetTemplate(scene, reopened.asset);
    try {
      const instance = template.instantiate();
      try {
        for (const clip of raw.clips) instance.sampleClip(clip.id, clip.duration / 2);
        for (const socket of raw.sockets) assert(instance.sockets.has(socket.id));
        report.characters.push({
          id: raw.id,
          sha256: hash(text),
          studioChars: initial.store.snapshot.text.length,
          clips: raw.clips.length,
          sockets: raw.sockets.length,
          ...compiled.asset.metrics,
        });
      } finally {
        instance.dispose();
      }
    } finally {
      template.dispose();
    }
    assert.deepEqual(resources(scene), before, file);
  }
  report.characterRemaining = resources(scene);
  report.architecture = await architecture(scene);
  const expected = JSON.parse(readFileSync('research/geometry/queen/verified.json')).results;
  const hashes = [
    expected.original.sha256,
    expected.crescent.sha256,
    expected.hook.sha256,
    report.characters.at(-1).sha256,
  ];
  for (const [i, sha256] of hashes.entries()) {
    const path = join(combat, String(i + 1));
    const {
      ok,
      browser,
      sha256: actual,
      combat: battle,
      preview,
    } = JSON.parse(readFileSync(join(path, 'report.json')));
    assert(ok);
    assert.equal(actual, sha256);
    assert.equal(battle.seed, 42);
    assert(battle.poseDelta > 0);
    assert.deepEqual(
      battle.damage.map((d) => [d.tick, d.sourceId, d.targetId, d.amount > 0]),
      [
        [20, 'player', 'boss', true],
        [96, 'boss', 'player', true],
      ],
    );
    assert.deepEqual(battle.remaining, { instances: 0, meshes: 0, materials: 0, nodes: 0 });
    const images = {};
    for (const view of [
      'front',
      'side',
      'quarter',
      'arena',
      'windup',
      'impact',
      ...Object.keys(preview.motion).map((k) => 'clip-' + k),
    ]) {
      const png = readFileSync(join(path, view + '.png'));
      const { pixels, channels } = decodePng(png);
      let changed = 0;
      for (let k = 0; k < pixels.length; k += channels)
        if (pixels[k] !== pixels[0] || pixels[k + 1] !== pixels[1] || pixels[k + 2] !== pixels[2])
          changed++;
      assert(changed > 100, view);
      images[view] = hash(png);
    }
    assert.equal(Object.keys(preview.motion).length, 8);
    report.combat.push({ sha256, browser, battle, preview, images });
  }
} finally {
  scene.dispose();
  engine.dispose();
}
report.disposed = resources(scene);
assert(Object.values(report.disposed).every((n) => n === 0));
writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(
  'PASS',
  report.characters.length,
  'characters, Building v3, arcade, four battles, cleanup',
);
