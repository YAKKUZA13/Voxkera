import { __collect, heapStats } from '../runtime/threads.js';

export function drain() {
  __collect();
}

export function probe() {
  const { heapBytes, allocated, freed, pending, liveBlockBytes, successfulAllocations } = heapStats();
  return {
    frontierBytes: heapBytes, allocated, freed, pending,
    liveBlocks: (successfulAllocations ?? allocated) - freed,
    successfulAllocations: successfulAllocations ?? null,
    liveBlockBytes: liveBlockBytes ?? null,
    reservedBytes: globalThis.__escapeSab.byteLength,
  };
}
