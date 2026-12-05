export const ENTERED = 0;
export const PROGRESS = 1;
export const PAUSED = 2;
export const RELEASE = 3;
export const WORDS = 4;
export const CANCEL_BIT = -2147483648;
export const PROGRESS_MASK = 2147483647;

export function iterate(value: number, count: number) {
  for (let i = 0; i < count; i++) {
    value = Math.imul(value, 1664525) + 1013904223 | 0;
  }
  return value;
}
