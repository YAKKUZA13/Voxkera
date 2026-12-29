import { z } from 'zod';
import { CHARACTER_LIMITS as limits } from '@voxkera/engine-recipe';
import { compileDesign } from '../../compile.mjs';
import { parseDesign } from '../../schema.mjs';
import { finish, painter } from './paint.mjs';

const profiles = {
  readable: { silhouette: 1, surface: 0, ornament: 0, materials: 1 },
  balanced: { silhouette: 2, surface: 1, ornament: 1, materials: 1 },
  rich: { silhouette: 2, surface: 2, ornament: 2, materials: 2 },
};
const ceilings = {
  parts: limits.parts,
  shapes: limits.parts * limits.shapesPerPart,
  voxels: limits.voxels,
  candidateCells: limits.candidateCells,
  meshingCells: limits.meshingCells,
  bytes: 1_000_000,
};
const level = z.number().int().min(0).max(2).optional();
export const detailSchema = z.strictObject({
  profile: z.enum(Object.keys(profiles)),
  silhouette: level,
  surface: level,
  ornament: level,
  materials: level,
  budget: z
    .strictObject(
      Object.fromEntries(
        Object.entries(ceilings).map(([k, max]) => [
          k,
          z.number().int().positive().max(max).optional(),
        ]),
      ),
    )
    .optional(),
});

// V1 may stop before returning metrics. Keep partial costs distinct and
// propagate unrelated validation errors (including errors in an injected build).
function hardLimit(error) {
  if (/^(Voxel budget exceeded while painting |Part budget exceeded at )/.test(error.message))
    return {
      reasons: [
        { key: error.message.startsWith('Voxel') ? 'voxels' : 'parts', message: error.message },
      ],
    };
  let failure;
  try {
    failure = JSON.parse(error.message);
  } catch {
    return;
  }
  const { issues, cost } = failure ?? {};
  if (
    !Array.isArray(issues) ||
    !issues.length ||
    !issues.every((i) => ['MeshingBudget', 'CandidateBudget', 'InputLimit'].includes(i.code))
  )
    return;
  return { reasons: issues, partialCost: cost };
}

function defaultBuild(base, decorate) {
  return compileDesign(base, { decorate });
}

export function compileWithDetail(base, detail, build = defaultBuild) {
  const { profile, budget, ...overrides } = detailSchema.parse(detail);
  const input = parseDesign(base);
  const requested = { ...profiles[profile] };
  for (const key of Object.keys(requested)) requested[key] = overrides[key] ?? requested[key];
  const caps = { ...ceilings };
  for (const key of Object.keys(caps)) caps[key] = budget?.[key] ?? caps[key];
  const attempts = [];
  const report = { profile, requested, budget: caps, attempts };
  const applied = { ...requested };
  // At most 3 x 3 builds. Do not assume that fewer shapes always mean
  // smaller AABBs. Rebuild and price each candidate after actual batching.
  for (;;) {
    const candidate = structuredClone(input);
    finish(candidate.palette, applied.materials);
    const changes = { silhouette: {}, raised: 0, inlaid: 0 };
    const trial = { levels: { ...applied }, changes };
    attempts.push(trial);
    let result;
    try {
      result = build(candidate, painter(candidate, applied, changes));
    } catch (error) {
      const failure = hardLimit(error);
      if (!failure) throw error;
      Object.assign(trial, failure);
    }
    if (!trial.reasons) {
      const {
        recipe,
        report: { metrics },
      } = result;
      trial.cost = {
        ...metrics,
        shapes: recipe.parts.reduce((n, p) => n + p.shapes.length, 0),
        bytes: Buffer.byteLength(JSON.stringify(recipe) + '\n'),
      };
      trial.reasons = Object.entries(caps)
        .filter(([key, max]) => trial.cost[key] > max)
        .map(([key, max]) => ({ key, actual: trial.cost[key], max }));
      if (!trial.reasons.length) {
        const inactive = [];
        if (applied.silhouette && !Object.values(changes.silhouette).some(Boolean))
          inactive.push('silhouette: no suitable rising segment');
        if (applied.surface && !changes.raised) inactive.push('surface: no exposed upper plate');
        if (applied.ornament && !changes.inlaid) inactive.push('ornament: no exposed waist');
        if (
          applied.materials &&
          ['trim', 'armor', 'shadow'].every(
            (key) => input.palette[key].toLowerCase() === candidate.palette[key].toLowerCase(),
          )
        )
          inactive.push('materials: palette already saturated');
        result.report.detail = { ...report, applied, inactive };
        return result;
      }
    }
    // Inlay changes box boundaries but occupies exactly the same cells.
    // Skip the rest of this row if no ornament level can fix the overrun.
    const volume = trial.reasons.some(
      (r) => r.key === 'voxels' || r.key === 'candidateCells' || r.code === 'CandidateBudget',
    );
    if (applied.ornament && !volume) {
      trial.reduce = 'ornament';
      applied.ornament--;
    } else if (applied.surface) {
      trial.reduce = 'surface';
      applied.surface--;
      applied.ornament = requested.ornament;
    } else {
      const error = new Error(
        'Detail budget exhausted with protected silhouette and base intact: ' +
          JSON.stringify(trial.reasons),
      );
      error.report = { detail: report };
      throw error;
    }
  }
}
