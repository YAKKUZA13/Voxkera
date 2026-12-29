import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import '@babylonjs/core/Culling/ray.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import {
  compileCharacterAsset,
  createCharacterAssetTemplate,
  createPackedCharacterBatch,
  createRuntimeModelCache,
  createRuntimeModelPipeline,
  precompileRuntimeModel,
  sampleCharacterClip,
} from '@voxkera/voxel-babylon';

function check(value, message) {
  if (!value) throw new Error(message);
}
const hit = { all: { tint: [1, 0.55, 0.55] } };
const sum = (a, f) => a.reduce((n, x) => n + f(x), 0);
const capacity = 512;
window.capture = async function (mode, bossName) {
  const canvas = document.querySelector('canvas');
  const engine = new Engine(canvas, false, { preserveDrawingBuffer: true });
  const scene = new Scene(engine);
  const camera = new FreeCamera('eye', new Vector3(0, 0, -10), scene);
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  const crowd = !bossName;
  const span = crowd ? 25.6 : 3.2;
  camera.orthoLeft = camera.orthoBottom = -span;
  camera.orthoRight = camera.orthoTop = span;
  new HemisphericLight('sky', Vector3.Up(), scene);
  const resources = () =>
    [
      scene.meshes,
      scene.geometries,
      scene.textures,
      scene.materials,
      scene.multiMaterials,
      scene.transformNodes,
    ].map((a) => a.length);
  const baseline = resources();
  const lod = mode.includes('lod'),
    packed = mode.includes('packed'),
    fallback = mode.includes('fallback');
  const gl = engine._gl;
  let calls, triangles, instanced, updates, bytes;
  for (const key of [
    'drawElements',
    'drawElementsInstanced',
    'drawArrays',
    'drawArraysInstanced',
  ]) {
    const fn = gl[key].bind(gl);
    gl[key] = (...args) => {
      calls++;
      const multi = key.endsWith('Instanced');
      instanced += Number(multi);
      triangles +=
        ((key.startsWith('drawElements') ? args[1] : args[2]) * (multi ? args.at(-1) : 1)) / 3;
      return fn(...args);
    };
  }
  const sub = gl.bufferSubData.bind(gl);
  gl.bufferSubData = (...args) => {
    if (args[0] === gl.ARRAY_BUFFER) {
      updates++;
      bytes += args[4]
        ? args[4] * args[2].BYTES_PER_ELEMENT
        : args[2].byteLength - (args[3] ?? 0) * args[2].BYTES_PER_ELEMENT;
    }
    return sub(...args);
  };
  const cache = createRuntimeModelCache({ maxBytes: 32 << 20 });
  const pipe = createRuntimeModelPipeline(scene, { cache, maxModelBytes: 16 << 20, workers: 1 });
  const sources = {};
  async function load(path, isBoss) {
    const input = new Uint8Array(await (await fetch(path)).arrayBuffer());
    const recipe = JSON.parse(new TextDecoder().decode(input));
    const options = { targetHeight: isBoss ? 3 : 1 };
    if (!lod && !mode.includes('rigid')) {
      const compiled = compileCharacterAsset(recipe);
      check(compiled.ok, 'compile');
      return { recipe, template: createCharacterAssetTemplate(scene, compiled.asset, options) };
    }
    const parents = new Set(recipe.parts.map((p) => p.parent));
    const leaves = recipe.parts.filter((p) => p.parent && !parents.has(p.id)).map((p) => p.id);
    const geometry = lod ? { kind: 'lod' } : { kind: 'rigid', leaves };
    const packet = await precompileRuntimeModel(input, { geometry, maxModelBytes: 16 << 20 });
    check(await cache.restore(packet.bytes, packet.sha256), 'restore');
    const r = await pipe.create(input, {
      geometry,
      template: {
        ...options,
        compactMaterials: true,
        thresholds: crowd ? [11, 8] : [192, 96],
        hysteresis: crowd ? 0.5 : 12,
      },
    });
    check(r.timings.cache === 'hit' && !pipe.status().workersStarted, 'cache miss');
    sources[path] = {
      triangles: r.lod?.triangles,
      rigid: r.rigid,
      key: packet.key,
      bytes: packet.bytes.length,
    };
    return { recipe, template: r.template };
  }
  const groups = [],
    actors = [],
    images = {},
    rows = [],
    picks = [];
  const { recipe, template } = await load('/mob', false);
  const model = crowd ? undefined : await load('/boss', true);
  const boss = model && model.template.instantiate();
  if (fallback) engine.getCaps().instancedArrays = false;
  const opts = { capacity, highlight: hit, bounds: 'affine', measureBounds: true };
  if (fallback) check(createPackedCharacterBatch(template, opts) === undefined, 'missing fallback');
  const owners = new Map();
  function spawn(i) {
    const x = crowd ? ((i % 23) - 11) * 2.1 : i ? 2.3 : -2.3;
    const y = crowd ? (11 - Math.floor(i / 23)) * 2.1 : 0;
    const size = crowd ? [1.3, 1, 0.6][i % 3] : 1;
    const yaw = 0.1 * (i % 5);
    const hurt = i % 31 === 3;
    const pose = sampleCharacterClip(recipe.clips[0], i * 0.13);
    if (packed) {
      let group = groups.find((g) => g.batch.liveCount < g.batch.capacity);
      if (!group) {
        const batch = createPackedCharacterBatch(template, opts);
        check(batch, 'missing packed');
        group = { batch, ids: new Map() };
        groups.push(group);
        batch.meshes.forEach((m) => owners.set(m, group));
      }
      const { batch, ids } = group;
      const h = batch.spawn(x, y, 0, yaw, size);
      ids.set(h, i);
      batch.setHighlighted(h, hurt);
      batch.applyPose(h, pose);
      actors.push({ x, y, batch, h });
    } else {
      const rig = template.instantiate();
      rig.root.position.set(x, y, 0);
      rig.root.rotation.y = yaw;
      rig.root.scaling.setAll(size);
      if (hurt) rig.setMaterialOverrides(hit);
      rig.applyPose(pose);
      for (const mesh of rig.root.getChildMeshes()) {
        mesh.isPickable = true;
        owners.set(mesh, i);
      }
      actors.push({ x, y, rig });
    }
  }
  function pick(i) {
    const { x, y } = actors[i];
    const px = (x / camera.orthoRight + 1) * 256,
      py = (1 - y / camera.orthoTop) * 256;
    for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
      const hit = scene.pick(px, py + dy, (mesh) => mesh.isEnabled() && owners.has(mesh));
      if (!hit?.pickedMesh) continue;
      const owner = owners.get(hit.pickedMesh);
      const id = packed
        ? owner.ids.get(owner.batch.resolvePick(hit.pickedMesh, hit.thinInstanceIndex))
        : owner;
      check(id === i, 'incorrect mouse pick ' + i + ' -> ' + id);
      picks.push(id);
      return;
    }
    throw new Error('mouse miss ' + i);
  }
  const sync = () => groups.forEach((g) => g.batch.sync());
  const stats = (key) => sum(groups, (g) => g.batch.stats()[key]);
  async function frame(label, change, snap = false) {
    const previous = stats('uploadedBytes'),
      previousUploads = stats('uploads');
    updates = bytes = 0;
    change();
    sync();
    check(
      stats('uploadedBytes') - previous === bytes && stats('uploads') - previousUploads === updates,
      'buffer mismatch ' + label,
    );
    const uploads = { updates, bytes };
    if (label === 'static') check(!bytes, 'static writes');
    await scene.whenReadyAsync();
    calls = triangles = instanced = 0;
    engine._drawCalls.fetchNewFrame();
    scene.render();
    const culled = label === 'culled';
    check(
      (culled ? calls === 0 : calls > 0) && calls === engine._drawCalls.current,
      'Babylon/GL calls ' + calls + '/' + engine._drawCalls.current,
    );
    check(gl.getError() === gl.NO_ERROR, 'GL error');
    const visible = [...owners.keys()].filter((m) => m.isEnabled());
    const expected =
      sum(visible, (m) => (m.getTotalIndices() / 3) * (packed ? m.thinInstanceCount : 1)) +
      (boss
        ? sum(
            boss.root.getChildMeshes().filter((m) => m.isEnabled()),
            (m) => m.getTotalIndices() / 3,
          )
        : 0);
    check(
      triangles === (culled ? 0 : expected),
      'triangles ' + label + ' ' + triangles + '/' + expected,
    );
    if (boss)
      check(boss.lod && model.template.liveInstances === 1 && calls > instanced, 'boss path');
    if (packed)
      check(
        stats('renderedActors') === actors.length &&
          groups.length === Math.ceil(actors.length / capacity),
        'wrong group count',
      );
    else check(instanced === 0, 'unexpected instancing');
    const row = {
      label,
      count: actors.length,
      groups: groups.length,
      meshes: owners.size,
      enabled: visible.length,
      sceneMeshes: scene.meshes.length,
      materials: scene.materials.length,
      calls,
      instanced,
      triangles,
      ...uploads,
      matrixCapacity: packed ? owners.size * capacity * 64 : 0,
      poseBytes: stats('poseBytes'),
      bossLevel: boss?.lod.level,
    };
    rows.push(row);
    if (snap) images[label] = canvas.toDataURL().split(',')[1];
  }
  const tint = () => {
    const a = actors[0];
    if (packed) a.batch.setHighlighted(a.h, true);
    else a.rig.setMaterialOverrides(hit);
  };
  const animate = () =>
    actors.forEach((a, i) => {
      const pose = sampleCharacterClip(recipe.clips[1], 0.27 + i * 0.01);
      if (packed) a.batch.applyPose(a.h, pose);
      else a.rig.applyPose(pose);
    });
  if (crowd) {
    for (let i = 0; i < 511; i++) spawn(i);
    await frame('511', () => {}, true);
    spawn(511);
    await frame('512', () => {});
    spawn(512);
    await frame('513', () => {}, true);
    pick(512);
    pick(3);
    await frame('static', () => {});
    await frame('hit', tint, true);
    pick(0);
    pick(511);
    await frame('walk', animate, true);
    await frame(
      'far',
      () => {
        camera.orthoTop = camera.orthoRight = 51.2;
        camera.orthoBottom = camera.orthoLeft = -51.2;
      },
      true,
    );
    if (lod) {
      const translate = (dx) =>
        actors.forEach((a, i) => {
          if (packed) a.batch.place(a.h, a.x + dx, a.y, 0, 0.1 * (i % 5), [1.3, 1, 0.6][i % 3]);
          else a.rig.root.position.x = a.x + dx;
        });
      await frame('culled', () => translate(200));
      await frame('returned', () => translate(0), true);
      pick(512);
      check(images.returned === images.far, 'visibility round trip');
    }
  } else {
    spawn(0);
    spawn(1);
    await frame('idle', () => {}, true);
    await frame(
      'impact',
      () => {
        tint();
        animate();
        const clip = model.recipe.clips.find((c) => c.events?.some((e) => e.id === 'impact'));
        check(clip, 'missing boss attack');
        boss.sampleClip(clip.id, 0.5);
        boss.setMaterialOverrides(hit);
      },
      true,
    );
    pick(0);
    pick(1);
  }
  groups.forEach((g) => g.batch.dispose());
  actors.forEach((a) => a.rig?.dispose());
  boss?.dispose();
  template.dispose();
  model?.template.dispose();
  pipe.dispose();
  cache.clear();
  check(
    resources().every((v, i) => v === baseline[i]),
    'resource leak ' + baseline + ' -> ' + resources(),
  );
  scene.dispose();
  engine.dispose();
  return { mode, bossName, sources, rows, images, picks };
};
