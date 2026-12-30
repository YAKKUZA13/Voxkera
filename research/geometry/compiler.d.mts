import type { CharacterAssetIssue } from '@voxkera/engine-recipe';
type Failure = { ok: false; errors: CharacterAssetIssue[] };
interface Estimate {
  part: string;
  candidates: number;
  tests: number;
  available: number;
  expandedNodes?: number;
  parameters?: {
    id: string;
    type: 'integer' | 'number';
    min: number;
    max: number;
    value: number;
  }[];
}
export function bindEdit(
  base: string,
  range: { part: string; start: number; count: number },
): Promise<Failure | { ok: true; edit: Record<string, unknown> }>;
export function compileEdit(
  base: string,
  edit: string,
  options: { estimateOnly: true },
): Promise<Failure | { ok: true; estimate: Estimate }>;
export function compileEdit(
  base: string,
  edit: string,
): Promise<
  | Failure
  | {
      ok: true;
      text: string;
      report: Estimate & {
        recipeSha256: string;
        replacement?: { boxes: number; voxels: number };
        metrics: { voxels: number; meshingCells: number; candidateCells: number };
      };
    }
>;
