import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as packed from '@voxkera/voxel-core';

const baseline = await import(pathToFileURL(resolve(process.argv[2] ??
  '../research-wave-d/packages/voxel-core/dist/index.js')));
const out = resolve(process.argv[3] ?? 'artifacts/stage-i/packing');
mkdirSync(out, { recursive: true });
const knight = readFileSync('examples/character/public/characters/black-gold-knight.json', 'utf8');
const voxel = (x, y, z) => ({ x, y, z, sx: 1, sy: 1, sz: 1, color: [.5, .3, .7], material: y & 1 });
const sparse = [];
for (const offset of [-100000, 100000]) for (let x = 0; x < 16; x++) {
  for (let z = 0; z < 16; z++) for (let y = 0; y < (x + z) % 5 + 1; y++) sparse.push(voxel(offset + x, y, z));
}
const wide = [voxel(-(2 ** 50), -(2 ** 50), 0), voxel(2 ** 50, 2 ** 50, 0), voxel(-0, 0, 0)];
const cases = {
  knight: engine => engine.compileCharacterAsset(JSON.parse(knight)),
  sparse: engine => engine.computeGreedyGeometry(sparse, false),
  wide: engine => engine.computeGreedyGeometry(wide, false),
};
const p = (values, q) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * q) - 1];
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const blocks = [];
for (const [scenario, work] of Object.entries(cases)) {
  const fingerprint = hash(work(baseline));
  assert.equal(hash(work(packed)), fingerprint, scenario);
  for (let block = 0; block < 7; block++) {
    const arms = block % 2 ? [['packed', packed], ['baseline', baseline]] : [['baseline', baseline], ['packed', packed]];
    for (const [variant, engine] of arms) {
      for (let warmup = 0; warmup < 4; warmup++) work(engine);
      const times = Array.from({ length: 12 }, () => {
        const start = performance.now();
        work(engine);
        return performance.now() - start;
      });
      blocks.push({ scenario, fingerprint, block, variant, times, p50: p(times, .5), p95: p(times, .95) });
    }
  }
}
const summary = Object.fromEntries(Object.keys(cases).map(scenario => {
  const control = blocks.filter(x => x.scenario === scenario && x.variant === 'baseline');
  const candidate = blocks.filter(x => x.scenario === scenario && x.variant === 'packed');
  return [scenario, { baseline: p(control.map(x => x.p50), .5), packed: p(candidate.map(x => x.p50), .5),
    ratio: p(control.map((x, i) => x.p50 / candidate[i].p50), .5),
    baselineP95: p(control.map(x => x.p95), .5), packedP95: p(candidate.map(x => x.p95), .5),
    wins: control.filter((x, i) => x.p50 > candidate[i].p50).length }];
}));
writeFileSync(join(out, 'trials.json'), JSON.stringify(blocks, null, 2));
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(summary);
