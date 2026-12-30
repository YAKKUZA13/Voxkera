// Isolated experiment. These analytic solids are deliberately outside the
// edit dialect. Interpolate continuous sections first, sample the grid last.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { SWEEP_LIMITS } from '../../e5/tapered-sweep.mjs';
import { packCells } from '../compiler.mjs';

const epsilon = 1e-9;
function inside(quad, x, y) {
  return quad.every(([u, v], i) => {
    const [a, b] = quad[(i + 1) % 4];
    return (a - u) * (y - v) - (b - v) * (x - u) >= -epsilon;
  });
}
function components(cells) {
  const pending = new Set(cells);
  let count = 0;
  for (const key of pending) {
    count++;
    const queue = [key.split(',').map(Number)];
    pending.delete(key);
    for (const p of queue)
      for (let j = 0; j < 3; j++)
        for (const sign of [-1, 1]) {
          const q = p.slice();
          q[j] += sign;
          if (pending.delete(q.join(','))) queue.push(q);
        }
  }
  return count;
}
function confirmExport(cells) {
  const boxes = packCells(
    new Map([...cells].map((key) => [key, { point: key.split(',').map(Number), color: 'bronze' }])),
  );
  if (boxes.length > CHARACTER_LIMITS.shapesPerPart)
    return { error: 'ShapeBudget', boxes: boxes.length };
  const recipe = JSON.parse(
    readFileSync(new URL('../revolve/plinth.json', import.meta.url), 'utf8'),
  );
  recipe.parts[1].shapes = boxes;
  const compiled = compileCharacterAssetText(JSON.stringify(recipe));
  if (!compiled.ok) return { error: compiled.errors[0].code };
  const { asset } = compiled;
  const points = asset.character.root.children[0].voxels;
  assert(points.every((p) => asset.recipe.palette[p.material].id === 'bronze'));
  assert.deepEqual(new Set(points.map(({ x, y, z }) => [x, y, z].join(','))), cells);
  return { boxes: boxes.length };
}

export function probe(kind, segments) {
  const bend = kind === 'bend' || kind === 'fold',
    thin = kind === 'thin';
  const radius = kind === 'fold' ? 2 : 12,
    width = thin ? 0.6 : 2,
    depth = thin ? 0.6 : 1;
  const offset = thin ? 5 : 0,
    height = thin ? 6 : 18,
    angle = bend ? Math.PI / 2 : Math.PI;
  const spec = { kind, segments };
  if (
    !['bend', 'twist', 'thin', 'fold'].includes(kind) ||
    !Number.isInteger(segments) ||
    segments < 1 ||
    segments > 32
  )
    return { ...spec, error: 'ProbeBounds' };
  if (bend && radius <= width) return { ...spec, error: 'Fold' };
  if (angle / segments >= Math.PI) return { ...spec, error: 'SingularSection' };
  const r = Math.ceil(Math.hypot(width + offset, depth));
  const [xmin, xmax, ymax, zmax] = bend
    ? [-radius, width, radius + width, depth]
    : [-r, r, height, r];
  const candidates = (xmax - xmin + 1) * (ymax + 1) * (2 * zmax + 1);
  if (
    candidates > CHARACTER_LIMITS.candidateCells ||
    4 * candidates * segments > SWEEP_LIMITS.distanceTests
  )
    return { ...spec, error: 'WorkBudget' };
  const sections = Array.from({ length: segments + 1 }, (_, i) => {
    const a = (angle * i) / segments,
      c = Math.cos(a),
      s = Math.sin(a);
    if (bend) return [radius - width, radius + width].map((d) => [d * c - radius, d * s]);
    return [
      [-width, -depth],
      [width, -depth],
      [width, depth],
      [-width, depth],
    ].map(([u, v]) => [(u + offset) * c - v * s, (u + offset) * s + v * c]);
  });
  const bands = bend
    ? sections.slice(1).map(([inner, outer], i) => [...sections[i], outer, inner])
    : [];
  const cells = new Set(),
    oracle = new Set();
  for (let y = 0; y <= ymax; y++) {
    const t = (y * segments) / height,
      i = Math.min(segments - 1, Math.floor(t));
    const quad = bend
      ? null
      : sections[i].map((p, j) => p.map((v, k) => v + (sections[i + 1][j][k] - v) * (t - i)));
    const a = (angle * y) / height,
      c = Math.cos(a),
      s = Math.sin(a);
    for (let x = xmin; x <= xmax; x++)
      for (let z = -zmax; z <= zmax; z++) {
        const key = [x, y, z].join(',');
        // The bend domain covers only the first quadrant around (-radius,0).
        const exact = bend
          ? Math.abs(Math.hypot(x + radius, y) - radius) <= width + epsilon
          : Math.abs(c * x + s * z - offset) <= width + epsilon &&
            Math.abs(-s * x + c * z) <= depth + epsilon;
        if (exact) oracle.add(key);
        if (bend ? bands.some((q) => inside(q, x, y)) : inside(quad, x, z)) cells.add(key);
      }
  }
  const common = [...cells].filter((p) => oracle.has(p)).length;
  const regions = components(cells);
  const result = {
    ...spec,
    candidates,
    expected: oracle.size,
    actual: cells.size,
    missing: oracle.size - common,
    extra: cells.size - common,
    iou: common / (oracle.size + cells.size - common),
    components: regions,
  };
  if (regions !== 1) return { ...result, error: 'Disconnected' };
  if (result.missing || result.extra) return { ...result, error: 'OccupancyMismatch' };
  return { ...result, ...confirmExport(cells) };
}
export function experiment() {
  return [
    ...['bend', 'twist'].flatMap((kind) =>
      [2, 4, 8, 12, 16, 18, 24, 32].map((n) => probe(kind, n)),
    ),
    probe('fold', 8),
    probe('twist', 1),
    probe('thin', 12),
    probe('bend', 33),
  ];
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(experiment(), null, 2));
