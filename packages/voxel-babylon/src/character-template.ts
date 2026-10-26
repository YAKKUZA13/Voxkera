import type { Scene } from '@babylonjs/core/scene.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { createCharacterMaterial } from './character-material.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { computeGreedyGeometry, partitionVoxelMaterials, type CompiledCharacterAsset } from '@voxkera/voxel-core';
import { applyGreedyGeometry } from './voxel-geometry.js';
import { createCharacterRigHandle } from './character-rig-handle.js';

/** Geometry/material owner. Closing spawning never invalidates live instances. */
export function createCharacterAssetTemplate(scene: Scene, input: CompiledCharacterAsset) {
  const asset = structuredClone(input);
  const materials = asset.recipe.palette.map((entry, index) => {
    const material = createCharacterMaterial(`${asset.recipe.id}:surface:${index}`, scene);
    material.diffuseColor = Color3.White();
    material.specularColor = Color3.FromArray(entry.surface?.specular ?? [.04, .04, .04]);
    material.emissiveColor = Color3.FromArray(entry.surface?.emissive ?? [0, 0, 0]).scale(entry.surface?.emissiveStrength ?? 0);
    material.useEmissiveAsIllumination = true;
    return material;
  });
  const multi = new MultiMaterial(`${asset.recipe.id}:surfaces`, scene); multi.subMaterials = materials;
  const masters = new Map<string, Mesh>();
  const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
  const walk = (part: CompiledCharacterAsset['character']['root']) => {
    for (const voxel of part.voxels) [voxel.x, voxel.y, voxel.z].forEach((v, axis) => {
      minimum[axis] = Math.min(minimum[axis]!, v - .5); maximum[axis] = Math.max(maximum[axis]!, v + .5);
    });
    if (part.voxels.length) {
      const geometry = computeGreedyGeometry(part.voxels, false), partition = partitionVoxelMaterials(geometry);
      const mesh = new Mesh(`character-template:${part.name}`, scene);
      applyGreedyGeometry(mesh, { ...geometry, indices: partition.indices });
      mesh.useVertexColors = true; mesh.material = multi; mesh.isPickable = false; mesh.setEnabled(false);
      mesh.releaseSubMeshes();
      for (const range of partition.ranges) new SubMesh(range.material, 0, mesh.getTotalVertices(), range.indexStart, range.indexCount, mesh);
      masters.set(part.name, mesh);
    }
    part.children.forEach(walk);
  };
  walk(asset.character.root);
  let references = 0, closed = false, released = false;
  const release = () => {
    if (!closed || references || released) return;
    released = true; masters.forEach(mesh => mesh.dispose(false, false));
    multi.dispose(false, false, false); materials.forEach(material => material.dispose());
  };
  const close = () => { closed = true; release(); };
  const observer = scene.onDisposeObservable.addOnce(close);
  return {
    get liveInstances() { return references; },
    get geometryCount() { return masters.size; },
    instantiate() {
      if (closed || scene.isDisposed) throw new Error('Character template has been disposed');
      const root = new TransformNode(`${asset.recipe.id}:instance`, scene);
      const norm = new TransformNode(`${asset.recipe.id}:normalized`, scene); norm.parent = root;
      const parts = new Map<string, TransformNode>();
      for (const definition of asset.recipe.parts) {
        const node = new TransformNode(definition.id, scene); parts.set(definition.id, node);
        const master = masters.get(definition.id);
        if (master) {
          const mesh = master.clone(`${definition.id}:visual`, node, true)!;
          mesh.setEnabled(true); mesh.position.set(...definition.pivot.map(v => -v) as [number, number, number]);
          mesh.isPickable = false;
        }
      }
      for (const definition of asset.recipe.parts) {
        const parent = asset.recipe.parts.find(part => part.id === definition.parent), node = parts.get(definition.id)!;
        node.parent = parent ? parts.get(parent.id)! : norm;
        node.position.set(...definition.pivot.map((v, i) => v - (parent?.pivot[i] ?? 0)) as [number, number, number]);
      }
      const scale = 1 / Math.max(1, maximum[1]! - minimum[1]!);
      norm.scaling.setAll(scale);
      norm.position.set(-(minimum[0]! + maximum[0]!) * scale / 2, -.5 - minimum[1]! * scale, -(minimum[2]! + maximum[2]!) * scale / 2);
      references++;
      return createCharacterRigHandle(asset, root, parts, () => { references--; release(); });
    },
    dispose() { scene.onDisposeObservable.remove(observer); close(); },
  };
}
