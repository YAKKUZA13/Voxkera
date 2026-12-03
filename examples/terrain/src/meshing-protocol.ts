import type { ChunkInput, meshChunk } from './mesh.js';
import { wordsPerQuad } from './mesh-payload.js';

export const MAX_JOBS = 16;
export const MAX_INPUT_BYTES = 8 * 1024 * 1024;
export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
export type TransferFormat = 'legacy' | 'packed';

export function maxQuads(side: number, format: TransferFormat) {
  const maxFaces = side ** 3 * 6;
  return format === 'legacy' ? Math.min(maxFaces, Math.floor(MAX_OUTPUT_BYTES / (Float64Array.BYTES_PER_ELEMENT * wordsPerQuad))) : maxFaces;
}

export type Request = { type: 'ping'; buffer: ArrayBuffer }
  | { type: 'mesh'; id: number; input: ChunkInput; format: TransferFormat };
export type Reply = { type: 'ready'; buffer: ArrayBuffer } | { type: 'error'; id: number; message: string }
  | { type: 'mesh'; id: number; buffer: ArrayBuffer; work: ReturnType<typeof meshChunk>['work']; packMs: number };
