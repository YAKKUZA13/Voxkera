export type ArvJob = { id: number; side: number; origin: number[]; halo: number[]; stamps: number[] };
export type MeshJobResult = {
  id: number; stamps: number[]; geometry: number[]; started: number;
  unpackMs: number; meshMs: number; clipMs: number;
};
export function meshJob(job: ArvJob): MeshJobResult;
export function wallTime(): number;
