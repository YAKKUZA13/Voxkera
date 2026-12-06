import { loadCharacterRecipe, validateCharacterRecipe, characterShapeBounds } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';

export const irVersion = 1;
export const options = Object.freeze({
  plain: Object.freeze({ deduplicate: false, axes: false }),
  dedup: Object.freeze({ deduplicate: true, axes: false }),
  axes: Object.freeze({ deduplicate: false, axes: true }),
  combined: Object.freeze({ deduplicate: true, axes: true }),
});
export const format = Object.freeze({
  partPrograms: Uint16Array, programStarts: Uint32Array, opcodes: Uint8Array, materials: Uint8Array,
  bounds: Float64Array, parameters: Float64Array, termStarts: Uint32Array, terms: Float64Array,
});
const axes = [0, 1, 2];
const now = () => performance.now();
const numberKey = value => Object.is(value, -0) ? '-0' : String(value);

export function readSource(source) {
  const started = now();
  const loaded = loadCharacterRecipe(source);
  const loadedAt = now();
  const normalized = loaded.ok ? validateCharacterRecipe(loaded.recipe) : loaded;
  return { normalized, loaderMs: loadedAt - started, validationMs: now() - loadedAt, passes: loaded.ok ? 2 : 1 };
}

export function actualCompiler(source) {
  const started = now();
  const loaded = loadCharacterRecipe(source);
  const loadedAt = now();
  const result = loaded.ok ? compileCharacterAsset(loaded.recipe) : loaded;
  return { result, loaderMs: loadedAt - started, compileMs: now() - loadedAt, passes: loaded.ok ? 2 : 1 };
}

function rowsOf(part, colors) {
  return part.shapes.map(shape => {
    const { min, max } = characterShapeBounds(shape);
    return {
      opcode: shape.kind === 'ellipsoid' ? 1 : 0,
      material: colors.get(shape.color), bounds: [...min, ...max],
      parameters: shape.kind === 'ellipsoid' ? [...shape.center, ...shape.radii] : [0, 0, 0, 0, 0, 0],
    };
  });
}

function rowKey(row) {
  return [row.opcode, row.material, ...row.bounds, ...row.parameters].map(numberKey).join(',');
}

function termsFor(row) {
  if (!row.opcode) return [];
  return axes.flatMap(axis => {
    const start = row.bounds[axis], stop = row.bounds[axis + 3];
    return Array.from({ length: Math.max(0, stop - start + 1) }, (_, index) =>
      ((start + index - row.parameters[axis]) / row.parameters[axis + 3]) ** 2);
  });
}

export function lower(normalized, variant) {
  const config = options[variant];
  if (!Object.hasOwn(options, variant) || !normalized.ok) throw new RangeError('H28 lower expects validated input and a declared variant');
  const start = now();
  const colors = new Map(normalized.recipe.palette.map(({ id }, index) => [id, index]));
  const input = normalized.recipe.parts.map(part => rowsOf(part, colors));
  const decodedAt = now();
  const arrays = Object.fromEntries(Object.keys(format).map(name => [name, []]));
  const known = new Map();
  arrays.programStarts.push(0);
  arrays.termStarts.push(0);
  for (const shapeRows of input) {
    const key = config.deduplicate ? shapeRows.map(rowKey).join('|') : undefined;
    if (config.deduplicate && known.has(key)) {
      arrays.partPrograms.push(known.get(key));
      continue;
    }
    const program = arrays.programStarts.length - 1;
    if (config.deduplicate) known.set(key, program);
    arrays.partPrograms.push(program);
    for (const row of shapeRows) {
      arrays.opcodes.push(row.opcode);
      arrays.materials.push(row.material);
      arrays.bounds.push(...row.bounds);
      arrays.parameters.push(...row.parameters);
      if (config.axes) arrays.terms.push(...termsFor(row));
      arrays.termStarts.push(arrays.terms.length);
    }
    arrays.programStarts.push(arrays.opcodes.length);
  }
  const plan = Object.fromEntries(Object.entries(format).map(([name, Typed]) => [name, Typed.from(arrays[name])]));
  return { plan, decodeLogicalMs: decodedAt - start, lowerAndPassesMs: now() - decodedAt,
    irBytes: planBytes(plan), programs: plan.programStarts.length - 1, shapes: plan.opcodes.length };
}

export const planBytes = plan => Object.values(plan).reduce((total, view) => total + view.byteLength, 0);

function compileError(path, code, message) {
  return { ok: false, errors: [{ path, code, message }] };
}

export function execute(normalized, plan, signal) {
  signal?.throwIfAborted();
  const { recipe, candidateCells, meshingCells } = normalized;
  const nodes = [];
  let count = 0;
  for (const [partIndex, part] of recipe.parts.entries()) {
    signal?.throwIfAborted();
    const program = plan.partPrograms[partIndex];
    const start = plan.programStarts[program], end = plan.programStarts[program + 1];
    const cells = new Map();
    for (let shape = start; shape < end; shape++) {
      const row = shape * 6;
      const opcode = plan.opcodes[shape];
      const index = plan.materials[shape];
      const rgb = recipe.palette[index].color;
      const [x0, y0, z0, x1, y1, z1] = plan.bounds.subarray(row, row + 6);
      const [cx, cy, cz, rx, ry, rz] = plan.parameters.subarray(row, row + 6);
      const tx = plan.termStarts[shape];
      const ty = tx + Math.max(0, x1 - x0 + 1);
      const tz = ty + Math.max(0, y1 - y0 + 1);
      const folded = plan.termStarts[shape + 1] > tx;
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          for (let z = z0; z <= z1; z++) {
            if (opcode) {
              const terms = plan.terms;
              const a = folded ? terms[tx + (x - x0)] : ((x - cx) / rx) ** 2;
              const b = folded ? terms[ty + (y - y0)] : ((y - cy) / ry) ** 2;
              const c = folded ? terms[tz + (z - z0)] : ((z - cz) / rz) ** 2;
              if (0 + a + b + c > 1) continue;
            }
            const key = `${x},${y},${z}`;
            if (!cells.has(key) && ++count > recipe.budget.maxVoxels) {
              return compileError('/budget/maxVoxels', 'VoxelBudget', 'Generated voxel budget exceeded');
            }
            cells.set(key, { x, y, z, sx: 1, sy: 1, sz: 1, color: [...rgb], material: index });
          }
        }
      }
    }
    if (part.shapes.length && cells.size === 0) {
      return compileError(`/parts/${partIndex}/shapes`, 'EmptyGeometry', 'Shapes do not contain any integer voxel centre');
    }
    nodes.push({ name: part.id, pivot: [...part.pivot], voxels: Array.from(cells.values()), children: [] });
  }
  const ids = new Map(nodes.map((node, id) => [node.name, id]));
  for (const [index, part] of recipe.parts.entries()) if (part.parent) nodes[ids.get(part.parent)].children.push(nodes[index]);
  const root = nodes[recipe.parts.findIndex(part => part.parent === undefined)];
  return { ok: true, asset: {
    character: { name: recipe.id, root, animKind: 'static' }, recipe,
    metrics: { parts: nodes.length, voxels: count, candidateCells, meshingCells },
  } };
}

export function irCompiler(source, variant, signal) {
  signal?.throwIfAborted();
  const { normalized, ...stages } = readSource(source);
  if (!normalized.ok) return { result: normalized, ...stages };
  const lowered = lower(normalized, variant);
  const started = now();
  const result = execute(normalized, lowered.plan, signal);
  const executionMs = now() - started;
  const { plan, ...layout } = lowered;
  return { result, ...stages, ...layout, executionMs };
}
