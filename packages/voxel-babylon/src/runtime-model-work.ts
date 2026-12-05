import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset, computeGreedyGeometry, partitionVoxelMaterials } from '@voxkera/voxel-core';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';

export type RuntimeRoles = { clips: readonly string[]; sockets: readonly string[] };
type PreparedPart = { name: string; positions: Float32Array<ArrayBuffer>; normals: Float32Array<ArrayBuffer>;
  colors: Float32Array<ArrayBuffer>; indices: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
  ranges: ReturnType<typeof partitionVoxelMaterials>['ranges'] };

export function prepareRuntimeModel(source: Uint8Array<ArrayBuffer>, maxPreparedBytes: number, roles?: RuntimeRoles) {
  const startedAt = performance.now();
  const parsed = loadCharacterRecipe(new TextDecoder('utf-8', { fatal: true }).decode(source));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  if (roles) {
    for (const id of roles.clips) if (!parsed.recipe.clips.some(clip => clip.id === id)) throw new Error(`Missing runtime clip ${id}`);
    for (const id of roles.sockets) if (!parsed.recipe.sockets.some(socket => socket.id === id)) throw new Error(`Missing runtime socket ${id}`);
  }
  const compiled = compileCharacterAsset(parsed.recipe);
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
    const { indices: ordered, ranges } = partitionVoxelMaterials(geometry);
    const wide = geometry.positions.length / 3 > 65536;
    const bytes = 4 * (geometry.positions.length + geometry.normals.length + geometry.colors.length) + ordered.length * (wide ? 4 : 2);
    metadataReservation += 1 + encoder.encode(JSON.stringify({ name: part.name, ranges })).byteLength;
    checkQuota(geometryBytes + bytes + metadataReservation);
    const positions = Float32Array.from(geometry.positions), normals = Float32Array.from(geometry.normals);
    const colors = Float32Array.from(geometry.colors);
    const indices = wide ? new Uint32Array(ordered.length) : new Uint16Array(ordered.length);
    for (let i = 0; i < ordered.length; i += 3) {
      indices[i] = ordered[i]; indices[i + 1] = ordered[i + 2]; indices[i + 2] = ordered[i + 1];
    }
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
