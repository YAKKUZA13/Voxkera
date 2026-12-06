import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { collectRigMeshes, createCharacterAssetTemplate } from '@voxkera/voxel-babylon';
import { owlSource } from './grouping.mjs';

export function biasCoplanarParts(actor) {
  collectRigMeshes(actor.root).forEach((mesh, index) => {
    mesh.position.z += index * .00016;
  });
}

/** Extract actual ready template buffers and keep material range identity. */
export function prepareAssets(scene, text, data) {
  const resolved = compileCharacterAsset(JSON.parse(text));
  if (!resolved.ok || resolved.asset.recipe.id !== owlSource.asset) throw new Error('Invalid H27 W3 Owl source');
  const templates = data.materials.map(material => createCharacterAssetTemplate(scene, resolved.asset, {
    materials: { all: { tint: material.tint, alpha: 1 } },
  }));
  const materials = templates.map(template => {
    const actor = template.instantiate();
    const material = collectRigMeshes(actor.root)[0].material;
    actor.dispose();
    return material;
  });
  const actor = templates[0].instantiate();
  const positions = [], normals = [], colors = [], indicesByMaterial = materials[0].subMaterials.map(() => []);
  let nativeIndexBytes = 0;
  const point = Vector3.Zero(), transformed = Vector3.Zero();
  biasCoplanarParts(actor);
  for (const mesh of collectRigMeshes(actor.root)) {
    const world = mesh.computeWorldMatrix(true);
    const vertexOffset = positions.length / 3;
    const points = mesh.getVerticesData(VertexBuffer.PositionKind);
    const directions = mesh.getVerticesData(VertexBuffer.NormalKind);
    const rgba = mesh.getVerticesData(VertexBuffer.ColorKind);
    if (!points || !directions || !rgba || rgba.length !== points.length / 3 * 4) throw new Error('Missing Owl vertex attributes');
    for (let i = 0; i < points.length; i += 3) {
      point.set(points[i], points[i + 1], points[i + 2]);
      Vector3.TransformCoordinatesToRef(point, world, transformed);
      positions.push(transformed.x, transformed.y, transformed.z);
      point.set(directions[i], directions[i + 1], directions[i + 2]);
      Vector3.TransformNormalToRef(point, world, transformed);
      transformed.normalize();
      normals.push(transformed.x, transformed.y, transformed.z);
    }
    for (const value of rgba) colors.push(value);
    const indices = mesh.getIndices();
    nativeIndexBytes += indices.length * (mesh.geometry.getIndexBuffer().is32Bits ? 4 : 2);
    for (const range of mesh.subMeshes) {
      const target = indicesByMaterial[range.materialIndex];
      for (let i = range.indexStart; i < range.indexStart + range.indexCount; i++) target.push(indices[i] + vertexOffset);
    }
  }
  actor.dispose();
  const vcount = positions.length / 3;
  const sourceMax = Math.max(...Array.from({ length: vcount }, (_, index) => {
    const i = index * 3;
    return Math.hypot(positions[i], positions[i + 1], positions[i + 2]);
  }));
  if (sourceMax > data.geometries[0].radius + .0005) throw new Error('Actual Owl geometry exceeds frozen radius');
  const ranges = [];
  let at = 0;
  for (const [material, indices] of indicesByMaterial.entries()) if (indices.length) {
    ranges.push({ material, start: at, count: indices.length });
    at += indices.length;
  }
  const IndexArray = vcount > 65_535 ? Uint32Array : Uint16Array;
  const indices = IndexArray.from(indicesByMaterial.flat());
  const base = { positions: Float32Array.from(positions), normals: Float32Array.from(normals),
    colors: Float32Array.from(colors), indices, vcount, ranges };
  const packets = new Map();

  function geometry(id) {
    if (!id) return base;
    if (packets.has(id)) return packets.get(id);
    const { scaleX, scaleZ } = data.geometries[id];
    const pos = new Float32Array(base.positions.length), norm = new Float32Array(base.normals.length);
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] = base.positions[i] * scaleX;
      pos[i + 1] = base.positions[i + 1];
      pos[i + 2] = base.positions[i + 2] * scaleZ;
      const x = base.normals[i] / scaleX, y = base.normals[i + 1], z = base.normals[i + 2] / scaleZ;
      const length = Math.hypot(x, y, z) || 1;
      norm.set([x / length, y / length, z / length], i);
    }
    const packet = { ...base, positions: pos, normals: norm };
    packets.set(id, packet);
    return packet;
  }
  return { templates, materials, base, geometry, sourceMax, nativeIndexBytes,
    dispose: () => templates.forEach(template => template.dispose()) };
}

export const packetBytes = packet =>
  packet.positions.byteLength + packet.normals.byteLength + packet.colors.byteLength + packet.indices.byteLength;

