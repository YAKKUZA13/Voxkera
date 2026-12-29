import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import {
  createCharacterAssetTemplate,
  createRigidCharacterTemplate,
  getCharacterTemplateFootprint,
} from '@voxkera/voxel-babylon';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fixture, bosses } from './fixtures.mjs';

const game = process.env.ARPG_ROOT;
assert(
  game && process.argv[2],
  'Usage: ARPG_ROOT=... node scripts/runtime-compiler/rigid-audit.mjs NEW_REPORT.json',
);
const engine = new NullEngine(),
  scene = new Scene(engine);
const cases = bosses(game);
const dir = join(game, 'assets/characters');
for (const f of readdirSync(dir)
  .filter((s) => s.endsWith('.json'))
  .sort())
  cases[f.slice(0, -5)] = fixture(join(dir, f));

// Hash each directed, indexed triangle with its surface label and rigid owner.
// Sorting preserves multiplicity while allowing draw order to change.
function compare(template, owners) {
  const instance = template.instantiate();
  try {
    const rows = [];
    const meshes = instance.root.getChildMeshes();
    let ranges = 0;
    for (const mesh of meshes) {
      const id = mesh.parent.name,
        owner = owners.get(id) ?? id;
      const vertices = mesh.getVerticesData('position'),
        colors = mesh.getVerticesData('color'),
        normals = mesh.getVerticesData('normal'),
        indices = mesh.getIndices();
      const keys = Array.from({ length: vertices.length / 3 }, (_, i) =>
        [
          ...vertices.slice(i * 3, i * 3 + 3),
          ...normals.slice(i * 3, i * 3 + 3),
          ...colors.slice(i * 4, i * 4 + 4),
        ].join(','),
      );
      for (const sub of mesh.subMeshes) {
        ranges++;
        for (let i = sub.indexStart; i < sub.indexStart + sub.indexCount; i += 3) {
          const a = keys[indices[i]],
            b = keys[indices[i + 1]],
            c = keys[indices[i + 2]];
          assert(a && b && c);
          rows.push(owner + '|' + sub.materialIndex + '|' + a + '|' + b + '|' + c);
        }
      }
    }
    const sha = createHash('sha256');
    for (const row of rows.sort()) sha.update(row + '\n');
    return {
      meshes: meshes.length,
      subMeshes: ranges,
      triangles: rows.length,
      geometryBytes: getCharacterTemplateFootprint(template).geometryBytes,
      triangleSha256: sha.digest('hex'),
    };
  } finally {
    instance.dispose();
  }
}
const results = [];
for (const [name, { recipe, leaves, sha256 }] of Object.entries(cases)) {
  const parsed = compileCharacterAsset(recipe);
  assert(parsed.ok, name);
  const baseline = createCharacterAssetTemplate(scene, parsed.asset);
  const { template, report } = createRigidCharacterTemplate(scene, parsed.asset, leaves);
  const owners = new Map(report.merged.map((m) => [m.part, m.owner]));
  const before = compare(baseline, owners),
    after = compare(template, owners);
  assert.equal(before.triangleSha256, after.triangleSha256, name);
  assert.deepEqual(baseline.metadata, template.metadata);
  assert.equal(before.geometryBytes, after.geometryBytes);
  assert.equal(before.meshes - after.meshes, owners.size);
  assert(after.subMeshes <= before.subMeshes);
  results.push({ name, sha256, before, after, report });
  template.dispose();
  baseline.dispose();
  assert.deepEqual(
    [
      scene.meshes.length,
      scene.transformNodes.length,
      scene.materials.length,
      scene.multiMaterials.length,
      scene.geometries.length,
    ],
    [0, 0, 0, 0, 0],
  );
}
scene.dispose();
engine.dispose();
writeFileSync(process.argv[2], JSON.stringify(results, null, 2) + '\n', { flag: 'wx' });
console.log('PASS geometry and resources', results.length);
