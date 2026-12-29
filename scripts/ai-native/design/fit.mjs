import { measureForm } from '../check-form.mjs';
import { compileDesign } from './compile.mjs';

// Search a small set of silhouette variations. No arbitrary voxel edits or
// changes to the supplied plan. Always rebuild from the original design.
export function fitDesign(design, plan) {
  const original = compileDesign(design);
  const initial = measureForm(original.character, plan);
  const below = (w) => w.value < w.expected[0];
  const has = (suffix, low) =>
    initial.warnings.some((w) => w.path.endsWith(suffix) && below(w) === low);
  const originalWaist = design.torso[0][0];
  const widths = [1],
    depths = [1],
    waists = [originalWaist];
  if (has('aspect', false) || has('.span', false) || has('.fill', true)) widths.push(0.9, 0.8, 0.7);
  if (has('aspect', true) || has('.span', true) || has('.fill', false)) widths.push(1.1, 1.2, 1.3);
  if (has('depthRatio', true)) depths.push(1.25, 1.5, 1.75);
  if (has('depthRatio', false)) depths.push(0.85, 0.7);
  // If a hem is flattened into a short plinth, raise the waist towards
  // the next profile station without displacing the core or shoulders.
  if (design.robe && has('.fill', true)) {
    const max = Math.min(
      design.torso[1][0] - 1,
      design.coreY,
      ...design.limbs.map((l) => l.path[0][1]),
    );
    const waist = Math.min(max, design.robe.hemY + Math.round(initial.height * 0.3));
    if (waist > originalWaist) waists.unshift(waist);
  }
  const paths = new Set(initial.warnings.map((w) => w.path));
  const penalty = (m) =>
    m.warnings.reduce((total, w) => {
      const edge = w.expected[below(w) ? 0 : 1];
      return total + Math.abs(edge - w.value) / Math.max(0.01, edge);
    }, 0);
  const trials = [];
  let best = { design, ...original, measured: initial, adjustment: null };
  for (const width of widths)
    for (const depth of depths)
      for (const waist of waists) {
        if (width === 1 && depth === 1 && waist === originalWaist) continue;
        const candidate = structuredClone(design);
        candidate.torso[0][0] = waist;
        for (const limb of candidate.limbs)
          for (const p of limb.path) {
            p[0] = Math.sign(p[0]) * Math.round(Math.abs(p[0]) * width);
            p[2] = Math.sign(p[2]) * Math.round(Math.abs(p[2]) * depth);
          }
        const adjustment = { width, depth, waist };
        let result;
        try {
          result = compileDesign(candidate);
        } catch (e) {
          trials.push({ ...adjustment, error: e.message });
          continue;
        }
        const measured = measureForm(result.character, plan);
        const { warnings } = measured;
        trials.push({ ...adjustment, warnings: warnings.map((w) => w.path) });
        if (
          warnings.some((w) => !paths.has(w.path)) ||
          result.report.contacts.components > original.report.contacts.components
        )
          continue;
        if (
          warnings.length < best.measured.warnings.length ||
          (warnings.length === best.measured.warnings.length &&
            penalty(measured) < penalty(best.measured))
        ) {
          best = { design: candidate, ...result, measured, adjustment };
        }
        if (!warnings.length) return { ...best, initial, trials };
      }
  return { ...best, initial, trials };
}
