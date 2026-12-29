import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import {
  compileCharacterAsset,
  createCharacterLodTemplate,
  createCharacterAssetTemplate,
  createPackedCharacterBatch,
  getCharacterTemplateFootprint,
  type CharacterInstance,
} from '@voxkera/voxel-babylon';

const engine = new NullEngine();
const scene = new Scene(engine);
const camera = new FreeCamera('eye', new Vector3(0, 0, -3), scene);
scene.activeCamera = camera;
camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
const recipe = JSON.parse(readFileSync('tests/fixtures/warden.json', 'utf8'));
recipe.clips[0].events = [{ id: 'impact', time: 0.4 }];
recipe.palette[1].surface = { emissive: [1, 0.2, 0.05], emissiveStrength: 2 };
const result = compileCharacterAsset(recipe);
assert(result.ok);
const asset = result.asset,
  original = structuredClone(asset);
const resources = () =>
  [
    scene.meshes,
    scene.geometries,
    scene.materials,
    scene.multiMaterials,
    scene.transformNodes,
    scene.textures,
  ].map((x) => x.length);
const baseline = resources();
for (const opts of [
  { hysteresis: -1 },
  { thresholds: [120, 100] as const },
  { hysteresis: Infinity },
  { thresholds: [100, 0] as const },
]) {
  assert.throws(() => createCharacterLodTemplate(scene, asset, opts), /threshold/);
}
assert.deepEqual(resources(), baseline);
const { template, report } = createCharacterLodTemplate(scene, asset);
assert.deepEqual(asset, original);
const plain = createCharacterAssetTemplate(scene, asset);
assert.deepEqual(template.metadata, plain.metadata);
assert.equal(createPackedCharacterBatch(template, { capacity: 2 }), undefined);
const a = plain.instantiate(),
  b = template.instantiate();
const child = new TransformNode('sword', scene);
const detach = b.attach('weapon', child);
const active = (rig: CharacterInstance) => rig.root.getChildMeshes().filter((m) => m.isEnabled());
const meshCost = (rig: CharacterInstance) =>
  active(rig).reduce((n, m) => n + m.getTotalIndices() / 3, 0);
assert.equal(meshCost(a), report.triangles[0]);
assert(report.triangles[0] > report.triangles[1] && report.triangles[1] >= report.triangles[2]);
assert(
  getCharacterTemplateFootprint(template).geometryBytes >
    getCharacterTemplateFootprint(plain).geometryBytes,
);
assert(report.switches.every((s) => s.after < s.before && Number.isFinite(s.rms)));
// Independently reconstruct each oriented unit square from Babylon index buffers
// and submesh ranges, including small emissive details.
function surface(rig: CharacterInstance) {
  const keys: string[] = [];
  for (const m of active(rig)) {
    const positions = m.getVerticesData('position')!,
      normals = m.getVerticesData('normal')!,
      indices = m.getIndices()!;
    for (const range of m.subMeshes)
      for (let i = range.indexStart; i < range.indexStart + range.indexCount; i += 6) {
        const corners = Array.from(indices.slice(i, i + 6));
        const normal = Array.from(normals.slice(corners[0] * 3, corners[0] * 3 + 3));
        const bounds = [0, 1, 2].map((k) => corners.map((c) => positions[3 * c + k]));
        const lo = bounds.map((axis) => Math.min(...axis)),
          hi = bounds.map((axis) => Math.max(...axis));
        const axis = normal.findIndex((n) => n !== 0),
          u = (axis + 1) % 3,
          v = (axis + 2) % 3;
        for (let x = lo[u]; x < hi[u]; x++)
          for (let y = lo[v]; y < hi[v]; y++)
            keys.push([m.parent!.name, range.materialIndex, normal, lo[axis], x, y].join('/'));
      }
  }
  return keys.sort();
}
const originalSurface = surface(a);
const ortho = (pixels: number) => {
  const half = engine.getRenderHeight(true) / (2 * pixels);
  camera.orthoTop = camera.orthoRight = half;
  camera.orthoBottom = camera.orthoLeft = -half;
};
const rigMeshes = b.root.getChildMeshes();
const saved = rigMeshes.map((m) => [
  m.geometry,
  m.getVertexBuffer('position'),
  m.geometry?.getIndexBuffer(),
  ...m.subMeshes,
]);
const before = resources();
function check(height: number, expected: number) {
  ortho(height);
  b.lod.update(camera);
  assert(Math.abs(b.lod.pixels - height) < 0.001);
  assert.equal(b.lod.level, expected);
  assert.equal(meshCost(b), report.triangles[expected]);
  assert.equal(active(b).length, active(a).length);
  assert.deepEqual(resources(), before);
  for (const [i, m] of rigMeshes.entries()) {
    const current = [
      m.geometry,
      m.getVertexBuffer('position'),
      m.geometry?.getIndexBuffer(),
      ...m.subMeshes,
    ];
    assert(current.length === saved[i].length && current.every((v, j) => v === saved[i][j]));
  }
}
for (const [pixels, level] of [
  [220, 0],
  [183, 0],
  [178, 1],
  [193, 1],
  [203, 1],
  [92, 1],
  [82, 2],
  [99, 2],
  [107, 2],
  [109, 1],
  [205, 0],
  [70, 2],
  [230, 0],
]) {
  check(pixels, level);
  assert.deepEqual(surface(b), originalSurface);
}
function comparePose() {
  for (const [id, node] of a.parts)
    assert.deepEqual(
      b.parts.get(id)!.computeWorldMatrix(true).asArray(),
      node.computeWorldMatrix(true).asArray(),
    );
  assert.deepEqual(
    child.computeWorldMatrix(true).asArray(),
    a.sockets.get('weapon')!.computeWorldMatrix(true).asArray(),
  );
}
for (const clip of asset.recipe.clips)
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    a.sampleClip(clip.id, clip.duration * t);
    b.sampleClip(clip.id, clip.duration * t);
    for (const [h, level] of [
      [216, 0],
      [135, 1],
      [72, 2],
    ]) {
      check(h, level);
      comparePose();
    }
  }
for (const rig of [a, b]) rig.play('stride', { restart: true });
let events = 0;
for (let i = 0; i < 120; i++) {
  check(i % 2 ? 70 : 250, i % 2 ? 2 : 0);
  const expected = a.advance(0.05),
    actual = b.advance(0.05);
  assert.deepEqual(actual, expected);
  events += actual.length;
  comparePose();
}
assert(events > 0);
const other = template.instantiate();
other.root.scaling.setAll(0.25);
ortho(230);
scene.render();
assert.equal(b.lod.level, 0);
assert.equal(other.lod.level, 2);
camera.viewport.height = 0.5;
scene.render();
assert.equal(b.lod.level, 1);
camera.viewport.height = 1;
camera.mode = Camera.PERSPECTIVE_CAMERA;
camera.position.z = -20;
scene.render();
assert.equal(b.lod.level, 2);
camera.position.z = -1;
scene.render();
assert.equal(b.lod.level, 0);
other.dispose();
const shared = rigMeshes[0].material;
b.setMaterialOverrides({ all: { tint: [1, 0.55, 0.55] } });
assert(rigMeshes.every((m) => m.material === rigMeshes[0].material && m.material !== shared));
b.clearMaterialOverrides();
assert(rigMeshes.every((m) => m.material === shared));
template.dispose();
assert.throws(() => template.instantiate(), /disposed/);
camera.position.z = -20;
scene.render();
assert.equal(b.lod.level, 2);
detach();
child.dispose();
b.dispose();
a.dispose();
plain.dispose();
assert.throws(() => b.lod.update(camera), /live/);
assert.deepEqual(resources(), baseline);
engine.getCaps().instancedArrays = true;
for (let i = 0; i < 3; i++) {
  const { template: t, report: r } = createCharacterLodTemplate(scene, asset, {
    compactMaterials: true,
  });
  assert.deepEqual(r, report);
  const item = t.instantiateShared();
  assert(item.instanced);
  camera.position.z = -20;
  scene.render();
  assert.equal(
    item.meshes.filter((m) => m.isEnabled()).reduce((n, m) => n + m.getTotalIndices() / 3, 0),
    r.triangles[2],
  );
  item.dispose();
  t.dispose();
  assert.deepEqual(resources(), baseline);
}
const tiny = structuredClone(recipe);
tiny.parts = [
  {
    id: 'one',
    pivot: [0, 0, 0],
    shapes: [{ kind: 'box', color: 'steel', min: [0, 0, 0], max: [0, 0, 0] }],
  },
];
tiny.sockets = [];
tiny.clips = [];
const tinyAsset = compileCharacterAsset(tiny);
assert(tinyAsset.ok);
const fallback = createCharacterLodTemplate(scene, tinyAsset.asset, {
  thresholds: [150, 65],
  hysteresis: 4,
});
assert.deepEqual(fallback.report.triangles, [12, 12, 12]);
assert.equal(fallback.template.geometryCount, 1);
const fixed = fallback.template.instantiate();
camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
ortho(115);
scene.render();
assert.equal(fixed.lod.level, 1);
assert.equal(meshCost(fixed), 12);
fixed.dispose();
fallback.template.dispose();
assert.deepEqual(resources(), baseline);
await new Promise((resolve) => setTimeout(resolve, 0));
assert(!scene.onBeforeRenderObservable.hasObservers());
scene.dispose();
engine.dispose();
console.log(
  'PASS LOD coverage, camera hysteresis, poses, events, socket, immutable buffers, shared meshes and teardown',
);
