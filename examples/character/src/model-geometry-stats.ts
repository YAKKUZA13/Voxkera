import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';

/** Counts each geometry allocation once. The template supplies float32 vertex attributes. */
export function modelGeometryStats(meshes: readonly Mesh[]) {
  const geometries = new Set(meshes.map(mesh => {
    if (!mesh.geometry) throw new Error(`Missing model geometry: ${mesh.name}`);
    return mesh.geometry;
  }));
  let vertices = 0, indices = 0, geometryBytes = 0;
  for (const geometry of geometries) {
    const vertexCount = geometry.getTotalVertices(), indexCount = geometry.getTotalIndices();
    const indexBuffer = geometry.getIndexBuffer();
    if (!indexBuffer) throw new Error(`Missing model index buffer: ${geometry.id}`);
    for (const kind of geometry.getVerticesDataKinds()) {
      geometryBytes += vertexCount * geometry.getVertexBuffer(kind)!.getSize() * Float32Array.BYTES_PER_ELEMENT;
    }
    geometryBytes += indexCount * (indexBuffer.is32Bits ? Uint32Array.BYTES_PER_ELEMENT : Uint16Array.BYTES_PER_ELEMENT);
    vertices += vertexCount;
    indices += indexCount;
  }
  return { geometries: geometries.size, vertices, triangles: indices / 3, geometryBytes };
}
