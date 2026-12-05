export type Workload = 'read' | 'write' | 'walk' | 'nested' | 'typed-call' | 'boxed-call' | 'numbers' | 'numeric';
export type Sample = { workload: Workload; count: number; passes: number; seed: number };

export function numericLoop(count: number, passes: number, seed: number) {
  let sum = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < count; i++) sum += (i + pass + seed) & 255;
  }
  return sum;
}
