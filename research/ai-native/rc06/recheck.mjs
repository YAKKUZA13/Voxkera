import assert from 'node:assert/strict';
import { readFileSync as file } from 'node:fs';
import { checkFolder, checkWorkload } from '../../../scripts/runtime-compiler/regression-check.mjs';
import { buildGame, sha } from '../../../scripts/runtime-compiler/regression-build.mjs';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
const json = (f) => JSON.parse(file(f));
const out = { recipes: {}, builds: {}, frames: 0, ticks: 0, scenes: {}, timings: [] };
for (const n of [5, 6])
  for (const model of ['astra', 'sol', 'luna', 'terra']) {
    const dir = 'research/ai-native/boss-lab/' + n + '-' + model + '/';
    const run = (name) => {
      const v = loadCharacterRecipe(file(dir + name + '.json', 'utf8'));
      if (!v.ok) return false;
      const r = compileCharacterAsset(v.recipe);
      return r.ok;
    };
    const first = run('first');
    const final = first || run('valid');
    assert(final);
    out.recipes[n + '-' + model] = { first, final };
  }
for (const boss of [false, true]) {
  const { manifest } = await buildGame(process.env.G, boss);
  out.builds[boss ? 'boss' : 'stage'] = Object.keys(manifest.files).length;
  for (const task of boss ? ['boss-proof', 'boss'] : ['proof', 'stage']) {
    const dir = 'artifacts/runtime-compiler/rc06-final/' + task;
    const meta = json(dir + '/manifest.json');
    assert.deepEqual(meta.manifest, manifest);
    const result = checkFolder(dir);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), json(dir + '/summary.json'));
    for (const r of result.results) {
      const read = (arm, suffix = '.json') =>
        file(dir + '/' + r.id + '-' + r.block + '-' + arm + suffix);
      if (boss)
        assert.equal(
          r.source,
          sha(file('research/ai-native/boss-lab/' + r.id[0] + '-astra/first.json')),
        );
      const [a, b] = ['baseline', 'candidate'].map((x) => JSON.parse(read(x)));
      if (r.frames) {
        assert.deepEqual(a.trace, b.trace);
        out.ticks += a.trace.length;
        for (const s of a.shots) {
          assert(read('baseline', '-' + s + '.png').equals(read('candidate', '-' + s + '.png')));
          out.frames++;
        }
        assert(r.frames.every((f) => f.draws[1] < f.draws[0] && f.triangles[0] === f.triangles[1]));
        out.scenes[r.id] = r.frames.find((f) => f.tick === (boss ? 96 : 60));
      } else {
        for (const [v, x] of [
          [a, r.baseline],
          [b, r.candidate],
        ])
          for (const [k, samples] of [
            ['frame', v.rawFrames ?? v.frames.map((f) => f.dt)],
            ['cpu', v.rawCpu ?? v.frames.map((f) => f.cpu)],
            ['gpu', v.rawGpu ?? v.frames.map((f) => f.gpu)],
          ]) {
            const rows = samples.filter(Number.isFinite).sort((a, b) => a - b);
            for (const rank of [95, 99])
              assert.equal(
                rows[Math.ceil((rank * rows.length) / 100) - 1] ?? null,
                x[k]['p' + rank],
              );
          }
        if (r.id === 'S3' && r.block === 1) {
          const reduced = {
            ...a,
            simulatedTicks: 1,
            simulationTick: 1,
            simulation: { ...a.simulation, samples: 1 },
          };
          checkWorkload('S3', reduced, false);
          out.oneTickAcceptedByWorkload = true;
        }
        out.timings.push({
          id: r.id,
          block: r.block,
          frames: [r.baseline.frame.samples, r.candidate.frame.samples],
          observed: [r.baseline.observedTicks, r.candidate.observedTicks],
          last: [a.simulationTick, b.simulationTick],
          percent: r.percent,
        });
      }
    }
  }
}
console.log(JSON.stringify(out, null, 2));
