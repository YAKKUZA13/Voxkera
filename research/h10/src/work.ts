export interface Job {
  lo: number;
  hi: number;
  rounds: number;
}

export interface LaneResult {
  sum: number;
  kernelMs: number;
  worker: string;
}

export interface Fixture {
  step(jobs: Job[]): Promise<LaneResult[]>;
  snapshot(): Float64Array;
}

export function jobsFor(size: number, lanes: number, rounds: number): Job[] {
  return Array.from({ length: lanes }, (_, lane) => ({
    lo: Math.floor(lane * size / lanes),
    hi: Math.floor((lane + 1) * size / lanes),
    rounds,
  }));
}

export function seedRow(index: number, seed: number) {
  return [
    (index * 17 + seed * 31) & 65535,
    (index * 29 + seed * 19) & 65535,
    (index + seed) % 17 + 1,
    (index * 3 + seed) % 23 + 1,
  ] as const;
}

export function transform(value: number, velocity: number, rounds: number) {
  for (let n = 0; n < rounds; n++) value = (value * 109 + velocity + n) & 65535;
  return value;
}
