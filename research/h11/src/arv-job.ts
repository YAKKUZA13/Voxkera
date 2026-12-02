import type { Sending } from '@arv/threads';
import { meshJob, wallTime, type ArvJob, type MeshJobResult } from './mesh.mjs';

export function executeArv(job: Sending<ArvJob>): Sending<MeshJobResult & { ready: number }> {
  const result = meshJob(job);
  return { ...result, ready: wallTime() };
}
