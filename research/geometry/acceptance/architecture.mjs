import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadRecipe, compile, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { VoxelStampRegistry, assembleRecipe } from '@voxkera/voxel-core';
import { validateSceneKit } from '@voxkera/engine-scene';
import { buildSceneKit } from '@voxkera/scene-babylon';
import { compileEdit } from '../compiler.mjs';
import { createHash } from 'node:crypto';
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
export const hash = (text) => createHash('sha256').update(text).digest('hex');
export function resources(scene) {
  return Object.fromEntries(
    ['meshes', 'geometries', 'materials', 'transformNodes', 'lights', 'textures'].map((key) => [
      key,
      scene[key].length,
    ]),
  );
}
export async function architecture(scene) {
  const portico = read('portico.json');
  const compileHall = () => {
    const registry = new VoxelStampRegistry(),
      built = compile(loadRecipe(portico), registry);
    assert(built.ok, JSON.stringify(built.errors));
    assert.equal(built.recipe.format_version, 2);
    assert.deepEqual(
      built.recipe.parts.map((p) => p.id),
      ['hall.walls', 'hall.roof', 'columns.0', 'columns.1', 'columns.2'],
    );
    const voxels = assembleRecipe(built.recipe.parts, registry);
    assert.equal(voxels.length, 737);
    return {
      parts: built.recipe.parts.length,
      voxels: voxels.length,
      voxelHash: hash(JSON.stringify(voxels)),
    };
  };
  const hall = compileHall();
  assert(!loadCharacterRecipe(portico).ok);
  const arcade = await compileEdit(
    read('../revolve/plinth.json'),
    read('../modifiers/arcade.json'),
  );
  assert(arcade.ok);
  assert.throws(() => loadRecipe(arcade.text));
  const recipe = JSON.parse(arcade.text);
  // Static, box-only example. A node centre is the midpoint of the inclusive grid interval.
  const spec = {
    formatVersion: 1,
    name: 'arcade',
    materials: recipe.palette.map(({ id, color }) => ({ id, baseColor: color, roughness: 0.8 })),
    nodes: recipe.parts[1].shapes.map(({ min, max, color }, i) => ({
      id: 'block-' + i,
      material: color,
      primitive: { kind: 'box', size: min.map((x, j) => max[j] - x + 1) },
      transform: { position: min.map((x, j) => (x + max[j]) / 2) },
    })),
    emitters: [],
    quality: {
      targetStyle: 'stone',
      criticalFeatures: ['three open bays'],
      failureModes: ['blocked passage'],
      requiredViews: ['front'],
    },
    budget: { maxNodes: 16, maxEstimatedTriangles: 192, maxEmitters: 0, maxAnimatedInstances: 0 },
  };
  const validated = validateSceneKit(spec);
  assert(validated.ok, JSON.stringify(validated.errors));
  assert.equal(validated.metrics.renderNodes, 10);
  for (const x of [-8, 0, 8]) {
    const hit = (y) =>
      spec.nodes.some((n) =>
        [x, y].every((v, i) => Math.abs(v - n.transform.position[i]) < n.primitive.size[i] / 2),
      );
    assert(!hit(6));
    assert(hit(11));
  }
  const before = resources(scene);
  for (let i = 0; i < 2; i++) {
    const view = buildSceneKit(scene, structuredClone(spec));
    try {
      assert(scene.meshes.length > before.meshes);
    } finally {
      view.dispose();
    }
    if (i === 0 && scene.textures.length === before.textures + 1) {
      assert.equal(scene.textures.at(-1), scene.environmentBRDFTexture);
      before.textures++;
    }
    assert.deepEqual(resources(scene), before);
  }
  assert.deepEqual(compileHall(), hall);
  return {
    buildingV3: hall,
    sceneKit: {
      ...validated.metrics,
      hash: hash(JSON.stringify(spec)),
      remaining: resources(scene),
    },
  };
}
