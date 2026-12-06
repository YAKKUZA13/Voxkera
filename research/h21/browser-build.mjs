import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { root } from '../../scripts/lib.mjs';

export const variants = ['string', 'packed-number'];
const suite = fileURLToPath(new URL('.', import.meta.url));
const voxelCore = join(root, 'packages/voxel-core/src');
const engineRecipe = join(root, 'packages/engine-recipe/src');

function replaceSource(source, from, to) {
  assert.equal(source.split(from).length, 2, 'H21 candidate does not match the baseline source');
  return source.replace(from, to);
}

const packedField = `
function boundedMapField(voxels: readonly Voxel[], bounds: VoxelBounds) {
  if (!Number.isSafeInteger(bounds.volume) || bounds.volume <= 0) return mapField(voxels);
  const [minX, minY, minZ] = bounds.min, [width, height, depth] = bounds.size;
  const cells = new Map<number, Cell>();
  let overflow: Map<string, Cell> | undefined;
  function index(x: number, y: number, z: number) {
    const dx = x - minX, dy = y - minY, dz = z - minZ;
    if (Number.isInteger(dx) && Number.isInteger(dy) && Number.isInteger(dz) &&
      dx >= 0 && dx < width && dy >= 0 && dy < height && dz >= 0 && dz < depth) {
      return dx + width * (dy + height * dz);
    }
    return -1;
  }
  for (const { x, y, z, color, material } of voxels) {
    cells.set(index(Math.round(x), Math.round(y), Math.round(z)), makeCell(color, material ?? 0));
  }
  return {
    get(x: number, y: number, z: number) {
      const key = index(x, y, z);
      return key >= 0 ? cells.get(key) : overflow?.get([x, y, z].join(','));
    },
    set(x: number, y: number, z: number, cell: Pick<Cell, 'color' | 'material'> | undefined) {
      const key = index(x, y, z);
      if (key >= 0) {
        if (cell) cells.set(key, makeCell(cell.color, cell.material));
        else cells.delete(key);
      } else {
        const farKey = [x, y, z].join(',');
        if (cell) (overflow ??= new Map()).set(farKey, makeCell(cell.color, cell.material));
        else overflow?.delete(farKey);
      }
    },
    stats: () => ({ typedBytes: 0, buildTypedBytes: 0, typedAllocations: 0, entries: cells.size + (overflow?.size ?? 0), idBytes: 0 }),
  };
}
`;

function studyBuildPlugin(variant, provenance) {
  const sourceIds = new Map(['character-asset.ts', 'greedy-field.ts', 'greedy-palette.ts'].map(filename =>
    [join(voxelCore, filename).replaceAll('\\', '/'), filename]));
  const hash = source => createHash('sha256').update(source).digest('hex');
  function candidateSource(source, filename) {
    if (filename === 'character-asset.ts') {
      const numericMap = replaceSource(source, 'const cells = new Map<string, Voxel>();', 'const cells = new Map<number, Voxel>();');
      return replaceSource(numericMap, 'const key = `${x},${y},${z}`;',
        'const key = x + 320 + 641 * (y + 320 + 641 * (z + 320));');
    }
    if (filename === 'greedy-field.ts') return source + '\nexport ' + packedField.trimStart();
    return replaceSource(replaceSource(source, 'makeCell, mapField, type Cell', 'makeCell, boundedMapField, type Cell'),
      ': mapField(voxels);', ': boundedMapField(voxels, bounds);');
  }
  return {
    name: 'voxkera-h21-packing-candidate',
    enforce: 'pre',
    buildStart() {
      if (variant === 'string') return;
      const schema = readFileSync(join(engineRecipe, 'character-schema.ts'), 'utf8');
      assert.match(schema, /const coordinate = z\.number\(\)\.min\(-256\)\.max\(256\);/);
      assert.match(schema, /const radius = z\.number\(\)\.positive\(\)\.max\(64\);/);
    },
    transform(source, id) {
      const filename = sourceIds.get(id);
      if (!filename) return;
      const compiled = variant === 'string' ? source : candidateSource(source, filename);
      provenance[filename] = { before: hash(source), after: hash(compiled), changed: source !== compiled };
      if (source !== compiled) return compiled;
    },
    buildEnd(error) {
      if (!error) assert.equal(Object.keys(provenance).length, sourceIds.size, 'Expected all isolated probe modules');
    },
  };
}

export async function buildAndServe(variant, outDir) {
  const provenance = {};
  const options = { root: suite, configFile: false, logLevel: 'error',
    build: { outDir, emptyOutDir: false, minify: false, rollupOptions: { input: join(suite, 'browser.html') } },
    resolve: { alias: {
      '@voxkera/voxel-core': join(voxelCore, 'index.ts'),
      '@voxkera/engine-recipe': join(engineRecipe, 'index.ts'),
    } },
    plugins: [studyBuildPlugin(variant, provenance)],
  };
  await build(options);
  const server = await preview({
    ...options, plugins: [], preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
  });
  return { server, outDir, provenance, url: 'http://127.0.0.1:' + server.httpServer.address().port + '/browser.html' };
}

