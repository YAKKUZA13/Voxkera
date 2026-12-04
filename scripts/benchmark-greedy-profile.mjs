import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createGreedyScratch, meshGreedy } from '../packages/voxel-core/dist/voxel-greedy.js';
import { fixtures, geometryDigest, newProfile, percentiles } from './greedy-fixtures.mjs';

const { values } = parseArgs({ options: { reference: { type: 'string' }, smoke: { type: 'boolean' } } });
const reference = values.reference && (await import(pathToFileURL(path.resolve(values.reference)))).computeGreedyGeometry;
const blocks = values.smoke ? 1 : 7, repeats = values.smoke ? 2 : 6;
const modes = reference ? ['previous', 'fresh', 'reused'] : ['fresh', 'reused'];
const summary = { environment: { node: process.version, os: os.version(), cpu: os.cpus()[0].model },
  reference: values.reference, blocks, repeats, fixtures: {} };
for (const [label, voxels] of Object.entries(fixtures())) {
  const hash = geometryDigest(reference ? reference(voxels, false) : meshGreedy(voxels, false));
  const scratch = createGreedyScratch();
  const trials = Object.fromEntries(modes.map(mode => [mode, []]));
  for (let block = 0; block < blocks; block++) {
    for (let order = 0; order < modes.length; order++) {
      const mode = modes[(block + order) % modes.length];
      const options = mode === 'reused' ? { scratch } : {};
      const build = mode === 'previous' ? () => reference(voxels, false) : () => meshGreedy(voxels, false, options);
      assert.equal(geometryDigest(build()), hash, `${label}: ${mode}`);
      const measurements = [];
      for (let i = 0; i < repeats; i++) {
        const start = performance.now();
        build();
        measurements.push(performance.now() - start);
      }
      const profile = mode === 'previous' ? undefined : newProfile();
      if (profile) meshGreedy(voxels, false, { ...options, profile });
      trials[mode].push({ ms: measurements, profile });
    }
  }
  summary.fixtures[label] = { voxels: voxels.length, hash, modes: Object.fromEntries(modes.map(mode => [mode, {
    ...percentiles(trials[mode].flatMap(trial => trial.ms)), trials: trials[mode],
  }])) };
  console.log(`${label}: mesh oracle passed`);
}
const folder = 'artifacts/optimization/greedy-profile';
mkdirSync(folder, { recursive: true });
const output = mkdtempSync(path.join(folder, 'run-'));
writeFileSync(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(output);
