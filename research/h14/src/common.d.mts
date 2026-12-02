export const WORDS: 7;
export const READY: 0;
export const GO: 1;
export const PROBE: 2;
export function now(): number;
export function spin(ms: number): void;
export function packet(lane: number, seq: number, start: number): number[];
export function verifyPacket(value: ArrayLike<number>, lane: number, seq: number): boolean;
export function observer(lanes: number, workMs: number): {
  next(value: ArrayLike<number>, depth: number): void;
  report(): { counts: number[]; latencies: number[][]; depths: number[]; finishedAt: number; drained: boolean };
};
