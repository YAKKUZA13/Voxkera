export function drain(): void;
export function probe(): {
  frontierBytes: number;
  allocated: number;
  freed: number;
  pending: number;
  liveBlocks: number;
  successfulAllocations: number | null;
  liveBlockBytes: number | null;
  reservedBytes: number;
};
