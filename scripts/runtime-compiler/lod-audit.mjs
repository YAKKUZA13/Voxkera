import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Scene } from '@babylonjs/core/scene.js';
import {
  compileCharacterAsset,
  createCharacterAssetTemplate,
  createCharacterLodTemplate,
  getCharacterTemplateFootprint,
} from '@voxkera/voxel-babylon';
import { fixture, bosses } from './fixtures.mjs';

const game = process.env.ARPG_ROOT;
assert(
  game && process.argv[2],
  'Usage: ARPG_ROOT=... node scripts/runtime-compiler/lod-audit.mjs NEW_REPORT.json',
);
const cases = bosses(game);
const dir = join(game, 'assets/characters');
for (const f of readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort())
  cases[f.slice(0, -5)] = fixture(join(dir, f));
const engine = new NullEngine(),
  scene = new Scene(engine);
const eye = new FreeCamera('test', new Vector3(0, 0, -4), scene);
eye.mode = Camera.ORTHOGRAPHIC_CAMERA;
const resources = () =>
  [
    scene.geometries,
    scene.materials,
    scene.multiMaterials,
    scene.meshes,
    scene.transformNodes,
    scene.textures,
  ].map((list) => list.length);
const baseline = resources(),
  rows = [];
const pose = (rig) =>
  [...rig.parts, ...rig.sockets].flatMap(([id, n]) => [id, ...n.computeWorldMatrix(true).asArray()]);
const cost = (rig) => {
  const meshes = rig.root.getChildMeshes().filter((m) => m.isEnabled());
  return {
    triangles: meshes.reduce((n, m) => n + m.getTotalIndices() / 3, 0),
    ranges: meshes.reduce((n, m) => n + m.subMeshes.length, 0),
    meshes: meshes.length,
  };
};
for (const [name, { recipe, sha256 }] of Object.entries(cases)) {
  const compiled = compileCharacterAsset(recipe);
  assert(compiled.ok);
  const plain = createCharacterAssetTemplate(scene, compiled.asset);
  const { template, report } = createCharacterLodTemplate(scene, compiled.asset);
  const before = plain.instantiate(),
    after = template.instantiate();
  const levels = [];
  const control = cost(before);
  const { triangles } = report;
  assert(triangles[0] >= triangles[1] && triangles[1] >= triangles[2]);
  const creation = ['createVertexBuffer', 'createIndexBuffer', 'createDynamicVertexBuffer'];
  const previous = creation.map((k) => engine[k]);
  try {
    for (const key of creation)
      engine[key] = () => {
        throw Error('Unexpected ' + key + ' at LOD change');
      };
    for (const [i, pixels] of [216, 135, 72, 135, 216].entries()) {
      const half = engine.getRenderHeight(true) / (2 * pixels);
      eye.orthoTop = eye.orthoRight = half;
      eye.orthoBottom = eye.orthoLeft = -half;
      after.lod.update(eye);
      const level = [0, 1, 2, 1, 0][i];
      assert.equal(after.lod.level, level);
      const measured = cost(after);
      assert.deepEqual(measured, { ...control, triangles: triangles[level] });
      if (i < 3) levels.push(measured);
      for (const clip of recipe.clips)
        for (const t of [0, 0.5, 1]) {
          before.sampleClip(clip.id, t * clip.duration);
          after.sampleClip(clip.id, t * clip.duration);
          assert.deepEqual(pose(after), pose(before));
        }
    }
  } finally {
    creation.forEach((k, i) => (engine[k] = previous[i]));
  }
  rows.push({
    name,
    sha256,
    levels,
    clips: recipe.clips.length,
    sockets: recipe.sockets.length,
    bytes: [plain, template].map((t) => getCharacterTemplateFootprint(t).geometryBytes),
  });
  plain.dispose();
  template.dispose();
  before.dispose();
  after.dispose();
  assert.deepEqual(resources(), baseline, name);
}
scene.dispose();
engine.dispose();
writeFileSync(process.argv[2], JSON.stringify(rows, null, 2) + '\n', { flag: 'wx' });
console.log(
  'PASS',
  rows.length,
  'assets',
  rows.reduce((n, r) => n + r.clips, 0),
  'clips',
  rows.reduce((n, r) => n + r.sockets, 0),
  'sockets',
);
