// Author-side estimates for generated arrays, before serializing a recipe.
// Use the host's public lattice bounds. No geometry or budget mutation.
export function geometryCost(
  parts,
  { characterShapeBounds, CHARACTER_LIMITS: limits },
) {
  const volume = (min, max) =>
    min.reduce((n, x, i) => n * Math.max(0, max[i] - x + 1), 1);
  const details = parts.map(({ id, shapes }) => {
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity];
    let candidateCells = 0;
    for (const shape of shapes) {
      const b = characterShapeBounds(shape);
      const cells = volume(b.min, b.max);
      candidateCells += cells;
      if (!cells) continue;
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], b.min[i]);
        max[i] = Math.max(max[i], b.max[i]);
      }
    }
    return {
      id,
      shapes: shapes.length,
      candidateCells,
      meshingCells: volume(min, max),
    };
  });
  return {
    parts: parts.length,
    maxParts: limits.parts,
    maxShapesPerPart: limits.shapesPerPart,
    oversized: details.filter((d) => d.shapes > limits.shapesPerPart),
    candidateCells: details.reduce((n, d) => n + d.candidateCells, 0),
    meshingCells: details.reduce((n, d) => n + d.meshingCells, 0),
    largestBounds: details
      .sort((a, b) => b.meshingCells - a.meshingCells)
      .slice(0, 5),
  };
}
