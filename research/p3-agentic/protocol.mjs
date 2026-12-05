import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const directory = fileURLToPath(new URL('.', import.meta.url));
export const variants = ['baseline', 'incident', 'recovery'];
export const modes = ['dom', 'dom-json', 'cdp', 'webmcp'];
export const families = ['main', 'resources', 'upload', 'queue', 'allocation', 'prepared'];
export const budget = { calls: 4, ms: 90_000, parallel: 4 };
export const hash = data => createHash('sha256').update(data).digest('hex');

export const observeTool = {
  name: 'observe_window',
  description: 'Read one observation window from the current model-batch replay.',
  inputSchema: { type: 'object', properties: { window: { type: 'string', enum: variants } },
    required: ['window'], additionalProperties: false },
  annotations: { readOnlyHint: true },
};

export function corpus(phase) {
  const seeds = phase === 'calibration' ? [10] : [23, 42];
  return seeds.flatMap((seed, block) => families.map((family, index) => {
    const model = block ? 'gpt-6.1-sol' : 'gpt-6.2-sol';
    const effort = (index + block) % 2 ? 'medium' : 'low';
    const id = hash(`voxkera-p3/1/${phase}/${seed}/${family}`).slice(0, 12);
    return { id, family, seed, model, effort };
  })).toSorted((a, b) => a.id.localeCompare(b.id));
}

export function schedule(cases) {
  return cases.flatMap((row, index) => modes.map((_, offset) => {
    const mode = modes[(index + offset) % modes.length];
    return { caseId: row.id, mode, model: row.model, effort: row.effort };
  }));
}
