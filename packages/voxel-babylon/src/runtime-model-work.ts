import { compileCharacterAssetText, computeGreedyGeometry, packVoxelMaterialIndices,
  type PreparedGeometryBuffers, type VoxelMaterialRange } from '@voxkera/voxel-core';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';

export type RuntimeRoles = { clips: readonly string[]; sockets: readonly string[] };
type PreparedPart = PreparedGeometryBuffers & { name: string; ranges: VoxelMaterialRange[] };

export function prepareRuntimeModel(source: Uint8Array<ArrayBuffer>, maxPreparedBytes: number, roles?: RuntimeRoles) {
  const startedAt = performance.now();
  const compiled = compileCharacterAssetText(new TextDecoder('utf-8', { fatal: true }).decode(source), recipe => {
    if (!roles) return;
    for (const id of roles.clips) if (!recipe.clips.some(clip => clip.id === id)) throw new Error(`Missing runtime clip ${id}`);
    for (const id of roles.sockets) if (!recipe.sockets.some(socket => socket.id === id)) throw new Error(`Missing runtime socket ${id}`);
  });
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
  const compileMs = performance.now() - startedAt;
  const { id, palette, clips, sockets } = compiled.asset.recipe;
  const rig = { id, palette, clips, sockets, parts: compiled.asset.recipe.parts.map(({ id, parent, pivot }) => ({ id, parent, pivot })) };
  const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
  const parts: PreparedPart[] = [];
  const stack = [compiled.asset.character.root];
  const encoder = new TextEncoder();
  // The six finite bounds values are conservatively reserved before the first part.
  let metadataReservation = encoder.encode(JSON.stringify({ rig, minimum, maximum, parts: [] })).byteLength + 256;
  const checkQuota = (bytes: number) => {
    if (bytes > maxPreparedBytes) throw new RuntimeModelQuotaError(`Prepared model exceeds ${maxPreparedBytes} bytes`);
  };
  checkQuota(metadataReservation);
  let meshMs = 0, packMs = 0, geometryBytes = 0;
  while (stack.length) {
    const part = stack.pop()!;
    for (let i = part.children.length - 1; i >= 0; i--) stack.push(part.children[i]);
    if (!part.voxels.length) continue;
    const meshStarted = performance.now();
    for (const { x, y, z } of part.voxels) {
      minimum[0] = Math.min(minimum[0], x - .5); maximum[0] = Math.max(maximum[0], x + .5);
      minimum[1] = Math.min(minimum[1], y - .5); maximum[1] = Math.max(maximum[1], y + .5);
      minimum[2] = Math.min(minimum[2], z - .5); maximum[2] = Math.max(maximum[2], z + .5);
    }
    const geometry = computeGreedyGeometry(part.voxels, false);
    const packedAt = performance.now();
    meshMs += packedAt - meshStarted;
    const wide = geometry.positions.length / 3 > 65536;
    const normalOffset = geometry.positions.length * Float32Array.BYTES_PER_ELEMENT;
    const colorOffset = normalOffset + geometry.normals.length * Float32Array.BYTES_PER_ELEMENT;
    const indexOffset = colorOffset + geometry.colors.length * Float32Array.BYTES_PER_ELEMENT;
    const bytes = indexOffset + geometry.indices.length * (wide ? 4 : 2);
    checkQuota(geometryBytes + bytes + metadataReservation);
    const buffer = new ArrayBuffer(bytes);
    const indexView = wide ? new Uint32Array(buffer, indexOffset) : new Uint16Array(buffer, indexOffset);
    const { indices, ranges } = packVoxelMaterialIndices(geometry, true, indexView);
    metadataReservation += 1 + encoder.encode(JSON.stringify({ name: part.name, ranges })).byteLength;
    checkQuota(geometryBytes + bytes + metadataReservation);
    const positions = new Float32Array(buffer, 0, geometry.positions.length);
    const normals = new Float32Array(buffer, normalOffset, geometry.normals.length);
    const colors = new Float32Array(buffer, colorOffset, geometry.colors.length);
    positions.set(geometry.positions);
    normals.set(geometry.normals);
    colors.set(geometry.colors);
    geometryBytes += bytes;
    parts.push({ name: part.name, positions, normals, colors, indices, ranges });
    packMs += performance.now() - packedAt;
  }
  const metadataBytes = encoder.encode(JSON.stringify({ rig, minimum, maximum,
    parts: parts.map(({ name, ranges }) => ({ name, ranges })) })).byteLength;
  checkQuota(geometryBytes + metadataBytes);
  return { rig, minimum, maximum, parts, compileMs, meshMs, packMs, geometryBytes, metadataBytes,
    metrics: compiled.asset.metrics };
}

export type RuntimePreparation = ReturnType<typeof prepareRuntimeModel>;
export type RuntimeWorkRequest = { id: number; source: Uint8Array<ArrayBuffer>; roles?: RuntimeRoles; maxPreparedBytes: number };
export type RuntimeWorkReply = { id: number; prepared: RuntimePreparation; beganAt: number; sentAt: number }
  | { id: number; error: string; quota: boolean };
