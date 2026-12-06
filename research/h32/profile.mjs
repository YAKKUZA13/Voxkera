import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, version as esbuildVersion } from 'esbuild';
import { fixtureId, profileCases } from './profile-config.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const outBase = path.join(root, 'artifacts/research/h32');
mkdirSync(outBase, { recursive: true });
const out = mkdtempSync(path.join(outBase, 'profile-'));
const startedAt = performance.now();
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const json = (file, value) => writeFileSync(path.join(out, file), JSON.stringify(value, null, 2) + '\n');
const bundle = path.join(out, 'profile-worker.mjs');
const cases = profileCases.map(fixtureId);
const baselineModule = path.resolve(root, 'packages/voxel-core/src/voxel-greedy.ts');
const lockfile = path.resolve(root, 'package-lock.json');
const built = await build({
  absWorkingDir: root,
  entryPoints: ['research/h32/profile-worker.mjs'],
  outfile: bundle,
  bundle: true,
  sourcemap: 'external',
  platform: 'node',
  format: 'esm',
  target: 'node24',
  metafile: true,
  alias: { '@voxkera/voxel-core': baselineModule },
});
const sourceInputs = Object.keys(built.metafile.inputs).sort().map(input => {
  const resolved = realpathSync(path.resolve(root, input));
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Outside worktree: ${resolved}`);
  return { input, resolved, sha256: hash(resolved) };
});
const provenance = {
  revision: git('rev-parse', 'HEAD'),
  treeStatus: git('status', '--short'),
  lockfileSha256: hash(lockfile),
  node: process.version, v8: process.versions.v8, esbuild: esbuildVersion,
  os: os.version(), cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, availableParallelism: os.availableParallelism(),
  baselineModule, sourceInputs,
  bundleSha256: hash(bundle), sourceMapSha256: hash(bundle + '.map'),
};
json('environment.json', provenance);
json('config.json', { cases, warmBatches: 2, repeats: 3, sampledSeparateProcess: true, sourceMaps: true, deadlineMs: 45000 });

const outcomes = [];
for (const fixture of cases) {
  for (const mode of ['phases', 'sampling']) {
    const remaining = Math.ceil(45000 - (performance.now() - startedAt));
    if (remaining <= 0) throw new Error(`Profile deadline reached. Partial outputs in ${out}`);
    const worker = spawnSync(process.execPath, [bundle, fixture, out, mode], {
      cwd: root, encoding: 'utf8', timeout: remaining, windowsHide: true,
    });
    const outcome = {
      fixture, mode, exit: worker.status, signal: worker.signal, error: worker.error?.message ?? null,
      stderr: worker.stderr, stdout: worker.stdout,
    };
    outcomes.push(outcome);
    json('outcomes.json', outcomes);
    if (worker.status !== 0) throw new Error(`${fixture} ${mode} failed. See ${out}\n${worker.stderr}`);
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
}

const phases = ['voxelMs', 'lookupMs', 'maskMs', 'mergeMs', 'emissionMs', 'clipAndPackMs'];
const summary = cases.map(fixture => {
  const report = JSON.parse(readFileSync(path.join(out, `${fixture}.json`), 'utf8'));
  const stock = report.rows.filter(row => !row.instrumented);
  const instrumented = report.rows.filter(row => row.instrumented);
  const stageMs = Object.fromEntries(phases.map(stage => [
    stage, median(instrumented.map(row => row.chunks.reduce((sum, chunk) => sum + chunk[stage], 0))),
  ]));
  const baselineMs = median(stock.map(row => row.elapsedMs));
  const instrumentedMs = median(instrumented.map(row => row.elapsedMs));
  return {
    fixture, baselineMs, instrumentedMs, profileOverheadRatio: instrumentedMs / baselineMs, stageMs,
    stockCoarseStagesMs: Object.fromEntries(['voxelMs', 'meshMs', 'clipAndPackMs'].map(stage => [
      stage, median(stock.map(row => row.chunks.reduce((sum, chunk) => sum + chunk[stage], 0))),
    ])),
    profiledSweeps: [...new Set(instrumented.flatMap(row => row.chunks.map(chunk => chunk.sweep)))],
    inputSha256: report.inputSha256,
    semantic: report.semantic,
  };
});
json('summary.json', summary);
console.table(summary.map(({ fixture, baselineMs, profileOverheadRatio, stageMs }) => ({
  fixture, baselineMs: +baselineMs.toFixed(3), profileOverheadRatio: +profileOverheadRatio.toFixed(3),
  ...Object.fromEntries(Object.entries(stageMs).map(([name, value]) => [name, +value.toFixed(3)])),
})));
console.log(out);
