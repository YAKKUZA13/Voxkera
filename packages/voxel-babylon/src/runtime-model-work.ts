import { compileCharacterAssetText, createPreparedGreedyMesher,
  type PreparedGeometryBuffers, type VoxelMaterialRange } from '@voxkera/voxel-core';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';
import type { RuntimeWasmKernel } from './runtime-rust-kernel.js';

export type RuntimeRoles = { clips: readonly string[]; sockets: readonly string[] };
type PreparedPart = PreparedGeometryBuffers & { name: string; ranges: VoxelMaterialRange[] };
const meshPrepared = createPreparedGreedyMesher();

export function prepareRuntimeModel(source: Uint8Array<ArrayBufferLike>, maxPreparedBytes: number, roles?: RuntimeRoles,
  mesher = meshPrepared) {
  const startedAt = performance.now();
  // Browsers require non-shared backing storage for TextDecoder input.
  const jsonBytes = source.buffer instanceof ArrayBuffer ? source : source.slice();
  const compiled = compileCharacterAssetText(new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes), recipe => {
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
    const packed = mesher(part.voxels, false, bytes => checkQuota(geometryBytes + bytes + metadataReservation), true);
    const packedAt = performance.now();
    meshMs += packedAt - meshStarted;
    const bytes = packed.positions.buffer.byteLength;
    const { ranges } = packed;
    metadataReservation += 1 + encoder.encode(JSON.stringify({ name: part.name, ranges })).byteLength;
    checkQuota(geometryBytes + bytes + metadataReservation);
    geometryBytes += bytes;
    parts.push({ name: part.name, ...packed });
    packMs += performance.now() - packedAt;
  }
  const metadataBytes = encoder.encode(JSON.stringify({ rig, minimum, maximum,
    parts: parts.map(({ name, ranges }) => ({ name, ranges })) })).byteLength;
  checkQuota(geometryBytes + metadataBytes);
  return { rig, minimum, maximum, parts, compileMs, meshMs, packMs, geometryBytes, metadataBytes,
    metrics: compiled.asset.metrics, kernel: undefined as { dispatches: number; copiedInputBytes: number; residentBytes: number } | undefined };
}

export type RuntimePreparation = ReturnType<typeof prepareRuntimeModel>;
export type RuntimeWorkRequest = { id: number; source: Uint8Array<ArrayBufferLike>; roles?: RuntimeRoles;
  maxPreparedBytes: number; wasmKernel?: RuntimeWasmKernel };
export type RuntimeWorkReply = { id: number; prepared: RuntimePreparation; beganAt: number; sentAt: number }
  | { id: number; error: string; quota: boolean };
