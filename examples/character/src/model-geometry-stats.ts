import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';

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

/** Hashes local geometry and draw ranges independently of the preset colors. */
export async function modelFingerprint(meshes: readonly Mesh[]) {
  const shape: Uint8Array[] = [], colors: Uint8Array[] = [];
  const encode = new TextEncoder();
  for (const mesh of [...meshes].sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
    const { minimum, maximum } = mesh.getBoundingInfo().boundingBox;
    shape.push(encode.encode(JSON.stringify({
      name: mesh.name, bounds: [minimum.asArray(), maximum.asArray()], vertices: mesh.getTotalVertices(),
      ranges: mesh.subMeshes.map(range => [range.materialIndex, range.verticesStart, range.verticesCount, range.indexStart, range.indexCount]),
    })));
    for (const kind of [VertexBuffer.PositionKind, VertexBuffer.NormalKind]) {
      shape.push(new Uint8Array(Float32Array.from(mesh.getVerticesData(kind)!).buffer));
    }
    shape.push(new Uint8Array(Uint32Array.from(mesh.getIndices()!).buffer));
    colors.push(new Uint8Array(Float32Array.from(mesh.getVerticesData(VertexBuffer.ColorKind)!).buffer));
  }
  async function digest(parts: Uint8Array[]) {
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('');
  }
  const [geometry, color] = await Promise.all([digest(shape), digest(colors)]);
  return { geometry, color };
}
