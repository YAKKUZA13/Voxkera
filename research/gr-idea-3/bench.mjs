import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { writeFileSync, appendFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const [tree, mode, destination] = process.argv.slice(2);
const source = root => pathToFileURL(resolve(root, 'packages/voxel-core/src/')).href + '/';
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@voxkera/voxel-core')
    return next(source('.') + 'voxel-masonry.ts', context);
  if (specifier.endsWith('.js') && context.parentURL?.includes('/voxel-core/src/'))
    return next(specifier.slice(0,-3) + '.ts', context);
  return next(specifier, context);
}});
const { fixtures, digest, geometryDigest } = await import('../../scripts/greedy-fixtures.mjs');
const inputs = fixtures();
const inputHash = digest(inputs);
const load = async root => (await import(source(root) + 'voxel-greedy.ts')).meshGreedy;
const builds = [await load('.'), await load(tree)];
const rows = [];
writeFileSync(destination, JSON.stringify({ inputHash, mode }) + '\n');

function countAllocations(build, voxels) {
  let count = 0;
  const types = ['Float64Array','Uint8Array','Uint16Array','Uint32Array'];
  const originals = types.map(name => globalThis[name]);
  try {
    types.forEach((name, i) => {
      globalThis[name] = new Proxy(originals[i], {
        construct(target, args) { count++; return Reflect.construct(target, args); }
      });
    });
    build(voxels, false);
    return count;
  } finally {
    types.forEach((name, i) => { globalThis[name] = originals[i]; });
  }
}

for (const [label, voxels] of Object.entries(inputs)) {
  const oracle = geometryDigest(builds[0](voxels, false));
  for (let block = 0; block < 7; block++) {
    for (let order = 0; order < 2; order++) {
      const arm = (block + order) % 2;
      const build = builds[arm];
      const hash = geometryDigest(build(voxels, false));
      const times = [];
      for (let repeat = 0; repeat < 6; repeat++) {
        const start = performance.now();
        build(voxels, false);
        times.push(performance.now() - start);
      }
      const row = { label, block, arm, hash, oracle, times, rss: process.memoryUsage.rss(),
        allocations: countAllocations(build, voxels) };
      appendFileSync(destination, JSON.stringify(row) + '\n');
      rows.push(row);
      assert.equal(hash, oracle, label + ' geometry changed');
    }
  }
}
assert.equal(digest(inputs), inputHash, 'Inputs changed');
assert.equal(rows.length, 84);
