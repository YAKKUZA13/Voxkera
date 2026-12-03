import { allocateMeshBuffers, isMeshBuffers, meshBufferBytes, packMeshBuffers, sealMeshBuffers, type MeshBuffers, type TerrainMesh } from './mesh-buffers.js';
import { MAX_OUTPUT_BYTES } from './meshing-protocol.js';
import type { MeshPlanes, Point } from './world.js';

function planeOffsets(mesh: MeshBuffers, origin: Point, stride: number) {
  const offsets = new Uint32Array(3 * stride + 1);
  let nextPlane = 0;
  for (let quad = 0; quad < mesh.materialIds.length; quad++) {
    const vertex = quad * 12;
    const axis = mesh.normals[vertex] ? 0 : mesh.normals[vertex + 1] ? 1 : 2;
    const plane = axis * stride + mesh.positions[vertex + axis] - origin[axis] + .5;
    while (nextPlane <= plane) offsets[nextPlane++] = quad;
  }
  offsets.fill(mesh.materialIds.length, nextPlane);
  return offsets;
}

export function replaceMeshPlanes(previous: TerrainMesh, partial: TerrainMesh, origin: Point, side: number, planes: MeshPlanes) {
  const cached = isMeshBuffers(previous) ? previous : packMeshBuffers(previous);
  const patch = isMeshBuffers(partial) ? partial : packMeshBuffers(partial);
  const stride = side + 1;
  const oldOffsets = planeOffsets(cached, origin, stride), newOffsets = planeOffsets(patch, origin, stride);
  const dirty = new Uint8Array(3 * stride);
  for (const [axis, items] of planes.entries()) for (const plane of items) dirty[axis * stride + plane] = 1;
  let quads = 0;
  for (let plane = 0; plane < dirty.length; plane++) {
    const offsets = dirty[plane] ? newOffsets : oldOffsets;
    quads += offsets[plane + 1] - offsets[plane];
  }
  if (meshBufferBytes(quads) > MAX_OUTPUT_BYTES) throw new Error('Terrain mesh exceeds the output byte limit');
  const output = allocateMeshBuffers(quads);
  let written = 0;
  for (let plane = 0; plane < dirty.length; plane++) {
    const source = dirty[plane] ? patch : cached;
    const offsets = dirty[plane] ? newOffsets : oldOffsets;
    const from = offsets[plane], to = offsets[plane + 1];
    if (from === to) continue;
    output.positions.set(source.positions.subarray(from * 12, to * 12), written * 12);
    output.normals.set(source.normals.subarray(from * 12, to * 12), written * 12);
    output.colors.set(source.colors.subarray(from * 16, to * 16), written * 16);
    output.materialIds.set(source.materialIds.subarray(from, to), written);
    const vertexDelta = (written - from) * 4;
    for (let i = from * 6; i < to * 6; i++) output.indices[i + (written - from) * 6] = source.indices[i] + vertexDelta;
    written += to - from;
  }
  return sealMeshBuffers(output);
}
