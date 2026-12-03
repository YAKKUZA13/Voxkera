import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { applyGreedyGeometry } from '@voxkera/voxel-babylon';
import { isMeshBuffers, type TerrainMesh } from './mesh-buffers.js';

export function uploadTerrainMesh(mesh: Mesh, geometry: TerrainMesh) {
  if (!isMeshBuffers(geometry)) {
    applyGreedyGeometry(mesh, geometry);
    return;
  }
  if (geometry.indices.BYTES_PER_ELEMENT === 4 && !mesh.getScene().getEngine().getCaps().uintIndices) {
    throw new Error('Terrain mesh requires 32-bit WebGL indices');
  }
  const data = new VertexData();
  data.positions = geometry.positions;
  data.normals = geometry.normals;
  data.colors = geometry.colors;
  data.indices = geometry.indices;
  data.applyToMesh(mesh, false);
  mesh.useVertexColors = true;
  mesh.hasVertexAlpha = false;
  const box = mesh.getBoundingInfo().boundingBox;
  const { min, max } = geometry.bounds;
  if (!box.minimum.equalsToFloats(...min) || !box.maximum.equalsToFloats(...max) ||
    mesh.geometry?.getIndexBuffer()?.is32Bits !== (geometry.indices.BYTES_PER_ELEMENT === 4)) {
    throw new Error('Terrain upload changed bounds or index width');
  }
}
