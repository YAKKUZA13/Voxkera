// Return an optional lower-resolution draft. Every attempt starts from the
// original source so quantisation errors never accumulate across passes.
const budgetErrors = new Set([
  'CandidateBudget',
  'MeshingBudget',
  'VoxelBudget',
]);

export function fitBudget(recipe, compileCharacterAssetText) {
  const attempts = [];
  for (let percent = 100; percent >= 70; percent -= 2) {
    const candidate = structuredClone(recipe);
    if (percent < 100) {
      const scale = (v) => v.map((x) => (x * percent) / 100);
      const snap = (v) =>
        scale(v).map((x) => Math.sign(x) * Math.round(Math.abs(x)));
      for (const part of candidate.parts) {
        part.pivot = scale(part.pivot);
        for (const shape of part.shapes) {
          if (shape.kind === 'box') {
            shape.min = snap(shape.min);
            shape.max = snap(shape.max);
          } else {
            shape.center = scale(shape.center);
            shape.radii = scale(shape.radii);
          }
        }
      }
      for (const socket of candidate.sockets)
        socket.position = scale(socket.position);
      for (const clip of candidate.clips)
        for (const track of clip.tracks) {
          for (const key of track.keys)
            key.translation = scale(key.translation);
        }
    }
    const result = compileCharacterAssetText(JSON.stringify(candidate));
    if (result.ok)
      return {
        ok: true,
        percent,
        recipe: candidate,
        metrics: result.asset.metrics,
        attempts,
      };
    attempts.push({ percent, errors: result.errors });
    if (!result.errors.every((error) => budgetErrors.has(error.code))) break;
  }
  return { ok: false, attempts };
}
