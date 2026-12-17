import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const alias = Object.fromEntries(['engine-recipe', 'voxel-core'].map(name =>
  ['@voxkera/' + name, resolve('packages', name, 'src/index.ts')]));

export async function fixtures() {
  const bundle = await build({ entryPoints: ['scripts/benchmark-models.mjs'], bundle: true,
    alias, platform: 'node', format: 'cjs', write: false });
  const module = { exports: {} };
  new Function('require', 'module', bundle.outputFiles[0].text)(require, module);
  return module.exports.modelFixtures(readFileSync('examples/character/public/characters/black-gold-knight.json'), 16).variants;
}

export async function worker(pool) {
  const plugin = { name: 'instrument', setup(builder) {
    builder.onLoad({ filter: /(greedy-palette|voxel-greedy|runtime-model-worker)\.ts$/ }, ({ path }) => {
      let contents = readFileSync(path, 'utf8');
      function edit(before, after) {
        assert.equal(contents.split(before).length, 2, before);
        contents = contents.replace(before, after);
      }
      if (path.endsWith('greedy-palette.ts')) {
        edit('new Uint32Array(voxels.length)', 'allocate(Uint32Array, voxels.length, "ids")');
        for (const type of ['Uint8Array', 'Uint16Array', 'Uint32Array'])
          edit('new ' + type + '(length)', 'allocate(' + type + ', length, "grid")');
      } else if (path.endsWith('voxel-greedy.ts')) {
        edit('if (cells <= maxScratchCells)', 'stats.scratch += cells * 9; if (cells <= maxScratchCells)');
        if (pool) {
          edit('const sweeps: Sweep[] = [];', 'begin(); try { const sweeps: Sweep[] = [];');
          edit('return { positions, normals, colors, indices, ranges };',
            'return { positions, normals, colors, indices, ranges }; } finally { release(); }');
        }
      } else {
        edit('const beganAt', 'reset(); stats.inputCopies = Number(!(source.buffer instanceof ArrayBuffer)); const beganAt');
        edit('{ id, prepared, beganAt,', '{ id, prepared, stats, beganAt,');
      }
      contents = 'import { allocate, stats, reset, begin, release } from ' +
        JSON.stringify(resolve('research/gr-idea-1/pool.mjs')) + ';\n' + contents;
      return { contents, loader: 'ts' };
    });
  }};
  const result = await build({ entryPoints: ['packages/voxel-babylon/src/runtime-model-worker.ts'],
    bundle: true, write: false, alias, plugins: [plugin], define: { POOLED: String(pool) } });
  return result.outputFiles[0].text;
}
