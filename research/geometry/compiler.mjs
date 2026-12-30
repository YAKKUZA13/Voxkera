import { z } from 'zod';
import { resolveParameters } from './modifiers/parameters.mjs';
import { applyModifier } from './modifiers/transforms.mjs';
import {
  CHARACTER_LIMITS as limits,
  loadCharacterRecipe,
  characterShapeBounds,
} from '@voxkera/engine-recipe';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { grid } from '../../scripts/ai-native/design/grid.mjs';
import { combine } from './csg/sets.mjs';
import {
  operation,
  checkTree,
  planOperations,
  fail,
  checkLimit,
  GeometryIssue,
} from './primitives.mjs';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const range = z.strictObject({
  part: z.string().min(1).max(64),
  start: z.int().min(0).max(63),
  count: z.int().min(1).max(64),
});
const schema = z.strictObject({
  kind: z.literal('geometry-edit'),
  version: z.literal(1),
  sourceSha256: digest,
  range: range.extend({ sha256: digest }),
  operations: z.array(operation).max(32),
});
const hash = async (text) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
    (n) => n.toString(16).padStart(2, '0'),
  ).join('');
const errorResult = (e) => {
  if (e instanceof GeometryIssue) return { ok: false, errors: [e.issue] };
  throw e;
};
function parse(schema, input) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const e = parsed.error.issues[0];
    fail('/' + e.path.join('/'), 'InvalidEdit', e.message);
  }
  return parsed.data;
}
function select(recipe, selection) {
  const index = recipe.parts.findIndex((p) => p.id === selection?.part);
  if (index < 0) fail('/range/part', 'UnknownPart', 'Missing target part');
  const shapes = recipe.parts[index].shapes;
  checkLimit(selection.start + selection.count, shapes.length, '/range', 'RangeOverflow');
  return {
    index,
    shapes,
    selected: shapes.slice(selection.start, selection.start + selection.count),
  };
}
export async function bindEdit(source, selection) {
  try {
    const loaded = loadCharacterRecipe(source);
    if (!loaded.ok) return loaded;
    const validated = parse(range, selection);
    const { selected } = select(loaded.recipe, validated);
    return {
      ok: true,
      edit: {
        kind: 'geometry-edit',
        version: 1,
        sourceSha256: await hash(source),
        range: { ...validated, sha256: await hash(JSON.stringify(selected)) },
        operations: [],
      },
    };
  } catch (e) {
    return errorResult(e);
  }
}

const axes = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];
// Ties go to the earliest axis order. Each trial consumes a fresh grid.
export function packCells(cells) {
  let best;
  for (const order of axes) {
    const g = grid({ used: 0, max: limits.voxels });
    for (const { point, color } of cells.values())
      g.dot(point[order[0]], point[order[1]], point[order[2]], color);
    const boxes = g.boxes(0);
    if (best && boxes.length >= best.length) continue;
    const restore = (v) => order.map((_, i) => v[order.indexOf(i)]);
    best = boxes.map((box) => ({ ...box, min: restore(box.min), max: restore(box.max) }));
  }
  return best;
}

// Strides exceed the full signed grid width including a one-cell neighbour.
// This counts face components without filling gaps or changing paint order.
function countComponents(pending) {
  let components = 0;
  for (const key of pending) {
    components++;
    const queue = [key];
    pending.delete(key);
    for (const k of queue)
      for (const stride of [1, 1024, 1048576]) {
        if (pending.delete(k - stride)) queue.push(k - stride);
        if (pending.delete(k + stride)) queue.push(k + stride);
      }
  }
  return components;
}

function raster(steps, limit, selected) {
  const cells = new Map(),
    loftConnectivity = [],
    modifiers = [],
    csgOccupancy = [];
  function evaluate(step, index, target) {
    const { op, path } = step;
    if (step.copies) {
      const { output, report } = applyModifier(step, evaluate(step.input, index), fail);
      checkLimit(output.size, limit, path, 'VoxelBudget');
      modifiers.push(report);
      csgOccupancy.push({ path, voxels: output.size });
      return output;
    }
    if (op.kind === 'csg') {
      const left = evaluate(step.left, index),
        right = evaluate(step.right, index);
      const result = combine(op.op, left, right);
      checkLimit(result.size, limit, path, 'VoxelBudget');
      csgOccupancy.push({ path, voxels: result.size });
      return result;
    }
    const map = target ?? new Map();
    const occupied = op.kind === 'loft' ? new Set() : null;
    function put(point, color) {
      map.set(point.join(','), { point, color });
      checkLimit(map.size, limit, path, 'VoxelBudget');
      occupied?.add(point[0] + 1024 * point[1] + 1048576 * point[2]);
    }
    if (op.kind === 'selected') visitShapes(selected, put);
    else
      step.rasterize((p) =>
        put(
          p.map((x, i) => x + op.offset[i]),
          op.color,
        ),
      );
    if (occupied)
      loftConnectivity.push({
        index,
        ...(target ? {} : { path }),
        voxels: occupied.size,
        components: countComponents(occupied),
      });
    if (!target) csgOccupancy.push({ path, voxels: map.size });
    return map;
  }
  for (const [index, step] of steps.entries()) {
    const map = evaluate(step, index, cells);
    if (map !== cells)
      for (const [key, value] of map) {
        cells.set(key, value);
        checkLimit(cells.size, limit, step.path, 'VoxelBudget');
      }
  }
  if (!cells.size)
    fail('/operations', 'EmptyResult', 'The replacement contains no voxels', {
      voxels: 0,
      csgOccupancy,
    });
  return { cells, loftConnectivity, csgOccupancy, modifiers };
}

// Reconstruct the intended part in original paint order independently of box packing.
function visitShapes(shapes, put) {
  for (const shape of shapes) {
    const { min, max } = characterShapeBounds(shape);
    for (let x = min[0]; x <= max[0]; x++)
      for (let y = min[1]; y <= max[1]; y++)
        for (let z = min[2]; z <= max[2]; z++) {
          const point = [x, y, z];
          if (
            shape.kind === 'ellipsoid' &&
            point.reduce((sum, c, i) => sum + ((c - shape.center[i]) / shape.radii[i]) ** 2, 0) > 1
          )
            continue;
          put(point, shape.color);
        }
  }
}
function paintShapes(cells, shapes) {
  visitShapes(shapes, (point, color) => cells.set(point.join(','), color));
}
function nodes(asset) {
  const result = new Map();
  function visit(part) {
    result.set(part.name, part.voxels);
    part.children?.forEach(visit);
  }
  visit(asset.character.root);
  return result;
}
function difference(before, after, selection, shapes, replacement) {
  const source = nodes(before),
    output = nodes(after);
  const delta = { missing: 0, extra: 0, recolored: 0 };
  const palette = before.recipe.palette;
  for (const [id, voxels] of source) {
    const expected = new Map();
    if (id === selection?.part) {
      paintShapes(expected, shapes.slice(0, selection.start));
      for (const [key, v] of replacement) expected.set(key, v.color);
      paintShapes(expected, shapes.slice(selection.start + selection.count));
    } else {
      for (const v of voxels) expected.set([v.x, v.y, v.z].join(','), palette[v.material].id);
    }
    for (const v of output.get(id) ?? []) {
      const key = [v.x, v.y, v.z].join(',');
      if (!expected.has(key)) delta.extra++;
      else if (expected.get(key) !== after.recipe.palette[v.material].id) delta.recolored++;
      expected.delete(key);
    }
    delta.missing += expected.size;
  }
  for (const [id, voxels] of output) if (!source.has(id)) delta.extra += voxels.length;
  return delta;
}

function verify(...args) {
  const delta = difference(...args);
  if (Object.values(delta).some(Boolean))
    fail('/operations', 'ExportMismatch', 'Export changed occupied cells or materials', delta);
  return delta;
}

// Read only JSON strings. All cheap checks and aggregate work bounds precede rasterization.
export async function compileEdit(source, editText, { estimateOnly = false } = {}) {
  try {
    if (typeof editText !== 'string') fail('/', 'InvalidEdit', 'Expected JSON text');
    checkLimit(editText.length, 65536, '/', 'EditSize');
    let raw;
    try {
      raw = JSON.parse(editText);
    } catch {
      fail('/', 'InvalidJSON', 'Invalid geometry JSON');
    }
    if (Array.isArray(raw?.operations)) checkTree(raw.operations, raw.range?.part);
    const parameters = raw?.parameters !== undefined ? resolveParameters(raw) : undefined;
    const edit = parse(schema, raw);
    const loaded = loadCharacterRecipe(source);
    if (!loaded.ok) return loaded;
    if ((await hash(source)) !== edit.sourceSha256)
      fail('/sourceSha256', 'StaleSource', 'Base file has changed');
    const { recipe } = loaded;
    const { index, shapes, selected } = select(recipe, edit.range);
    if ((await hash(JSON.stringify(selected))) !== edit.range.sha256)
      fail('/range/sha256', 'StaleRange', 'Selected shapes have changed');
    const { steps, totals } = planOperations(
      edit.operations,
      recipe.palette,
      selected,
      recipe.budget.maxVoxels,
    );
    const available = limits.shapesPerPart - shapes.length + edit.range.count;
    const estimate = {
      sourceSha256: edit.sourceSha256,
      editSha256: await hash(editText),
      sourceBytes: new TextEncoder().encode(source).byteLength,
      editBytes: new TextEncoder().encode(editText).byteLength,
      replacedShapes: edit.operations.length ? edit.range.count : 0,
      part: edit.range.part,
      ...(parameters ? { parameters } : {}),
      available,
      steps: steps.map(({ op, box, candidates, tests }) => ({
        kind: op.kind,
        ...(op.kind === 'csg'
          ? { op: op.op }
          : op.color
            ? { color: op.color }
            : { copies: op.count ?? 1 }),
        candidates,
        tests,
        min: box?.min ?? null,
        max: box?.max ?? null,
      })),
      ...totals,
    };
    if (estimateOnly) return { ok: true, estimate };
    const original = compileCharacterAssetText(source);
    if (!original.ok) return original;
    if (!steps.length)
      return {
        ok: true,
        text: source,
        report: {
          ...estimate,
          unchanged: true,
          recipeSha256: edit.sourceSha256,
          recipeBytes: estimate.sourceBytes,
          metrics: original.asset.metrics,
        },
      };
    const { cells, loftConnectivity, csgOccupancy, modifiers } = raster(
      steps,
      recipe.budget.maxVoxels,
      selected,
    );
    const boxes = packCells(cells);
    checkLimit(boxes.length, available, '/operations', 'ShapeBudget');
    // Preserve all unedited JSON values and order, including clip, pivot and socket data.
    const target = JSON.parse(source);
    target.parts[index].shapes.splice(edit.range.start, edit.range.count, ...boxes);
    // Retain signed zero in existing animation keys, which plain JSON.stringify drops.
    const text =
      JSON.stringify(target, (_, v) => (Object.is(v, -0) ? JSON.rawJSON('-0') : v)) + '\n';
    const compiled = compileCharacterAssetText(text);
    if (!compiled.ok) return compiled;
    const delta = verify(original.asset, compiled.asset, edit.range, shapes, cells);
    return {
      ok: true,
      text,
      report: {
        ...estimate,
        unchanged: false,
        recipeSha256: await hash(text),
        recipeBytes: new TextEncoder().encode(text).byteLength,
        target: 'CharacterRecipeV1',
        lostControls: [
          ...new Set(
            [...edit.operations, ...(totals.operationNodes ?? totals.csgNodes ?? [])].map(
              (op) => op.kind,
            ),
          ),
        ],
        ...(modifiers.length
          ? { modifiers, operationOccupancy: csgOccupancy }
          : csgOccupancy.length
            ? { csgOccupancy }
            : {}),
        metrics: compiled.asset.metrics,
        ...(loftConnectivity.length ? { loftConnectivity } : {}),
        replacement: { boxes: boxes.length, voxels: cells.size },
        delta,
        sourceDelta: difference(original.asset, compiled.asset),
        retainEditSource: true,
      },
    };
  } catch (e) {
    return errorResult(e);
  }
}

// Canonical bytes also cover the rig, palette, signed zero and occluded shapes.
// On mismatch, distinguish a representation change from a changed voxel map.
export async function compareEdit(source, editText, candidate) {
  const expected = await compileEdit(source, editText);
  if (!expected.ok) return expected;
  const { report } = expected;
  if (candidate === expected.text) return { ok: true, exact: true, report };
  const actual = compileCharacterAssetText(candidate);
  if (!actual.ok) return actual;
  const delta = difference(compileCharacterAssetText(expected.text).asset, actual.asset);
  return {
    ok: false,
    exact: false,
    errors: [
      {
        path: '/candidate',
        code: 'CandidateMismatch',
        message: 'Candidate differs from canonical V1 export',
        expectedSha256: report.recipeSha256,
        actualSha256: await hash(candidate),
        delta,
      },
    ],
  };
}
