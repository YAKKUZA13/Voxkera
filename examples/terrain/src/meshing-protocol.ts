import type { ChunkInput, meshChunk } from './mesh.js';
import { maxTypedQuads, meshBufferBytes } from './mesh-buffers.js';
import { wordsPerQuad } from './mesh-payload.js';
import type { WriterAccounting } from './mesh-writers.js';
import type { MeshTransport, SharedPacket } from './meshing-transport.js';

export const MAX_JOBS = 16;
export const MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
export type TransferFormat = 'legacy' | 'packed' | 'exact' | 'grow' | 'scratch';

export function maxQuads(side: number, format: TransferFormat) {
  const budget = format === 'legacy' ? Math.floor(MAX_OUTPUT_BYTES / (Float64Array.BYTES_PER_ELEMENT * wordsPerQuad))
    : maxTypedQuads(MAX_OUTPUT_BYTES);
  return Math.min(side ** 3 * 6, budget);
}

export function reserveMeshBytes(side: number, format: TransferFormat) {
  // One line contributes at most side + 1 unit faces on an axis, including its halo boundaries.
  const faces = Math.min(maxQuads(side, format), 3 * side * side * (side + 1));
  return format === 'legacy' ? faces * Float64Array.BYTES_PER_ELEMENT * wordsPerQuad : meshBufferBytes(faces);
}

export type Request = { type: 'ping'; buffer: ArrayBuffer }
  | { type: 'mesh'; id: number; input: ChunkInput; format: TransferFormat; crash?: boolean;
    transport?: MeshTransport; sharedHalo?: SharedPacket };
export type WorkerTransportSample = {
  startedAt: number; inputReadyAt: number; outputReadyAt: number;
  messages: number; inputBytes: number; outputBytes: number;
};
export type Reply = { type: 'ready'; buffer: ArrayBuffer } | { type: 'error'; id: number; message: string }
  | { type: 'mesh'; id: number; buffer: ArrayBuffer | SharedPacket; work: ReturnType<typeof meshChunk>['work'];
    packMs: number; writer: WriterAccounting; transport?: WorkerTransportSample };
