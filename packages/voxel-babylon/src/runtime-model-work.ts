import { createLodPlan, lodKey } from './character-lod.js';
import { rigidPlan } from './rigid-character.js';
import {
  compileCharacterAssetText,
  createPreparedGreedyMesher,
  computeGreedyGeometry,
  packVoxelMaterialIndices,
  type GreedyGeometry,
  type PreparedGeometryBuffers,
  type VoxelMaterialRange,
} from '@voxkera/voxel-core';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';
import type { RuntimeWasmKernel } from './runtime-rust-kernel.js';

// Bump for changes to recipe semantics, meshing, winding, rig, LOD or packet layout.
const endian = new Uint8Array(new Uint16Array([1]).buffer)[0] ? 'le' : 'be';
export const runtimePacketVersion = 'voxkera/0.3.0/character-v1/packet-1/' + endian;

export type RuntimeGeometry = { kind: 'lod' } | { kind: 'rigid'; leaves: readonly string[] };
export function snapshotGeometry(value?: RuntimeGeometry): RuntimeGeometry | undefined {
  if (value === undefined) return;
  if (value?.kind === 'lod') return { kind: 'lod' };
  if (
    value?.kind !== 'rigid' ||
    !Array.isArray(value.leaves) ||
    value.leaves.length > 128 ||
    value.leaves.some((id) => typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)) ||
    new Set(value.leaves).size !== value.leaves.length
  )
    throw new TypeError('Invalid runtime geometry profile');
  return { kind: 'rigid', leaves: [...value.leaves].sort() };
}

export type RuntimeRoles = { clips: readonly string[]; sockets: readonly string[] };
type PreparedPart = PreparedGeometryBuffers & { name: string; ranges: VoxelMaterialRange[] };
const meshPrepared = createPreparedGreedyMesher();

export function checkRoles(
  rig: { clips: readonly { id: string }[]; sockets: readonly { id: string }[] },
  roles?: RuntimeRoles,
) {
  if (!roles) return;
  for (const id of roles.clips)
    if (!rig.clips.some((clip) => clip.id === id)) throw new Error(`Missing runtime clip ${id}`);
  for (const id of roles.sockets)
    if (!rig.sockets.some((socket) => socket.id === id)) throw new Error(`Missing runtime socket ${id}`);
}

// Same contiguous transport layout as createPreparedGreedyMesher. All four
// views travel under one ownership transfer, including reduced LOD meshes.
export function geometryViews(buffer: ArrayBuffer, quads: number): PreparedGeometryBuffers {
  return {
    positions: new Float32Array(buffer, 0, quads * 12),
    normals: new Float32Array(buffer, quads * 48, quads * 12),
    colors: new Float32Array(buffer, quads * 96, quads * 16),
    indices: quads > 16384 ? new Uint32Array(buffer, quads * 160) : new Uint16Array(buffer, quads * 160),
  };
}
export const packedBytes = (quads: number) => quads * (quads > 16384 ? 184 : 172);

function packGeometry(geometry: GreedyGeometry, reserve: (n: number) => void) {
  const quads = geometry.indices.length / 6,
    bytes = packedBytes(quads);
  reserve(bytes);
  const views = geometryViews(new ArrayBuffer(bytes), quads);
  views.positions.set(geometry.positions);
  views.normals.set(geometry.normals);
  views.colors.set(geometry.colors);
  const { ranges } = packVoxelMaterialIndices(geometry, true, views.indices);
  return { ...views, ranges };
}

export function prepareRuntimeModel(
  source: Uint8Array<ArrayBufferLike>,
  maxPreparedBytes: number,
  roles?: RuntimeRoles,
  mesher = meshPrepared,
  profile?: RuntimeGeometry,
) {
  const startedAt = performance.now();
  // Browsers require non-shared backing storage for TextDecoder input.
  const jsonBytes = source.buffer instanceof ArrayBuffer ? source : source.slice();
  const compiled = compileCharacterAssetText(
    new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes),
    (recipe) => checkRoles(recipe, roles),
  );
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
  const compileMs = performance.now() - startedAt;
  const plan = profile?.kind === 'rigid' ? rigidPlan(compiled.asset, profile.leaves) : undefined;
  const lodPlan = profile?.kind === 'lod' ? createLodPlan({}) : undefined;
  const { id, palette, clips, sockets } = compiled.asset.recipe;
  const rig = {
    id,
    palette,
    clips,
    sockets,
    parts: compiled.asset.recipe.parts.map(({ id, parent, pivot }) => ({ id, parent, pivot })),
  };
  const minimum = [Infinity, Infinity, Infinity],
    maximum = [-Infinity, -Infinity, -Infinity];
  const parts: PreparedPart[] = [];
  const stack = [compiled.asset.character.root];
  const encoder = new TextEncoder();
  // The six finite bounds values are conservatively reserved before the first part.
  let metadataReservation =
    encoder.encode(JSON.stringify({ rig, minimum, maximum, parts: [] })).byteLength + 256;
  const checkQuota = (bytes: number) => {
    if (bytes > maxPreparedBytes)
      throw new RuntimeModelQuotaError(`Prepared model exceeds ${maxPreparedBytes} bytes`);
  };
  checkQuota(metadataReservation);
  let meshMs = 0,
    packMs = 0,
    geometryBytes = 0;
  const reserve = (bytes: number) => checkQuota(geometryBytes + bytes + metadataReservation);
  function append(name: string, packed: ReturnType<typeof meshPrepared>) {
    const bytes = packed.positions.buffer.byteLength;
    metadataReservation +=
      1 + encoder.encode(JSON.stringify({ name, ranges: packed.ranges })).byteLength;
    reserve(bytes);
    geometryBytes += bytes;
    parts.push({ name, ...packed });
  }
  while (stack.length) {
    const part = stack.pop()!;
    for (let i = part.children.length - 1; i >= 0; i--) stack.push(part.children[i]);
    if (!part.voxels.length) continue;
    const meshStarted = performance.now();
    for (const { x, y, z } of part.voxels) {
      minimum[0] = Math.min(minimum[0], x - 0.5);
      maximum[0] = Math.max(maximum[0], x + 0.5);
      minimum[1] = Math.min(minimum[1], y - 0.5);
      maximum[1] = Math.max(maximum[1], y + 0.5);
      minimum[2] = Math.min(minimum[2], z - 0.5);
      maximum[2] = Math.max(maximum[2], z + 0.5);
    }
    if (!plan && !lodPlan) {
      const packed = mesher(part.voxels, false, reserve, true);
      const packedAt = performance.now();
      meshMs += packedAt - meshStarted;
      append(part.name, packed);
      packMs += performance.now() - packedAt;
    } else {
      const full = plan ? plan.geometry(part) : computeGreedyGeometry(part.voxels, false);
      if (!full) continue;
      reserve(packedBytes(full.indices.length / 6));
      const reduced = lodPlan?.prepare(part, full);
      const packedAt = performance.now();
      meshMs += packedAt - meshStarted;
      append(part.name, packGeometry(full, reserve));
      if (reduced) append(lodKey(part.name), packGeometry(reduced, reserve));
      packMs += performance.now() - packedAt;
    }
  }
  const lod = lodPlan?.finish(0),
    rigid = plan?.report;
  const metadataBytes = encoder.encode(
    JSON.stringify({
      rig,
      minimum,
      maximum,
      lod,
      rigid,
      parts: parts.map(({ name, ranges }) => ({ name, ranges })),
    }),
  ).byteLength;
  checkQuota(geometryBytes + metadataBytes);
  return {
    version: runtimePacketVersion,
    rig,
    minimum,
    maximum,
    parts,
    lod,
    rigid,
    compileMs,
    meshMs,
    packMs,
    geometryBytes,
    metadataBytes,
    metrics: compiled.asset.metrics,
    kernel: undefined as
      | { dispatches: number; copiedInputBytes: number; residentBytes: number }
      | undefined,
  };
}

export type RuntimePreparation = ReturnType<typeof prepareRuntimeModel>;
export type RuntimeWorkRequest = {
  id: number;
  source: Uint8Array<ArrayBufferLike>;
  roles?: RuntimeRoles;
  maxPreparedBytes: number;
  profile?: RuntimeGeometry;
  wasmKernel?: RuntimeWasmKernel;
};
export type RuntimeWorkReply =
  | { id: number; prepared: RuntimePreparation; beganAt: number; sentAt: number }
  | { id: number; error: string; quota: boolean };
