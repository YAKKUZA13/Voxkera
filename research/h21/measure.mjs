import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { availableParallelism, cpus, platform, release, arch } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { productionTraces, syntheticTrace } from './capture.mjs';
import { boundaryChecks, createCache, envelope, replay, versions } from './representations.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const options = parseArgs({ options: {
  smoke: { type: 'boolean' }, blocks: { type: 'string' }, trials: { type: 'string' },
  output: { type: 'string' }, matrix: { type: 'boolean' },
} }).values;
function positiveInteger(arg, fallback) {
  const value = Number(options[arg] ?? fallback);
  assert.ok(Number.isSafeInteger(value) && value > 0, 'Invalid --' + arg);
  return value;
}
const blocks = positiveInteger('blocks', options.smoke ? 1 : 7);
const trials = positiveInteger('trials', options.smoke ? 1 : 5);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

boundaryChecks();
const traces = productionTraces();
for (const [index, count] of (options.matrix ? [1e3, 1e4, 1e5, 1e6] : [1e3, 1e4]).entries()) {
  const hit = [0, 50, 95, 99][index];
  traces.push(syntheticTrace('synthetic-' + count, count, count / 10, 417, hit, index % 2 !== 0));
}

const environment = {
  revision: git('rev-parse', 'HEAD'),
  dirty: git('status', '--porcelain', '--untracked-files=normal'),
  source: Object.fromEntries(['capture.mjs', 'measure.mjs', 'representations.mjs'].map(file =>
    [file, sha256(readFileSync(new URL(file, import.meta.url)))])),
  lockfileSha256: sha256(readFileSync(join(root, 'package-lock.json'))),
  node: process.version, v8: process.versions.v8, cpu: cpus()[0]?.model,
  logicalCpus: cpus().length, availableParallelism: availableParallelism(),
  platform: platform(), release: release(), arch: arch(),
  browser: null, gpu: null,
  unavailable: {
    browser: 'This standalone replay executes in Node.js',
    gpu: 'No GPU calls in this standalone replay',
    processPowerMode: 'Not sampled',
  },
};
const environmentId = sha256(JSON.stringify(environment));
const outputRoot = resolve(root, options.output ?? 'research/h21/results');
mkdirSync(outputRoot, { recursive: true });
const out = mkdtempSync(join(outputRoot, options.smoke ? 'smoke-' : 'pilot-'));
const rawPath = join(out, 'trials.ndjson');
const writeJson = (name, value) => writeFileSync(join(out, name + '.json'), JSON.stringify(value, null, 2) + '\n');
writeJson('environment', { environmentId, ...environment });

const config = {
  study: 'H21', exploratory: true, mode: options.smoke ? 'smoke' : 'pilot', blocks, trials,
  versions, timer: 'performance.now()', timerUnit: 'ms',
  phase: 'warm process, new Map per replay after equivalent priming',
  rows: traces.map(({ name, domain, input, maps }) => {
    const counts = {};
    let readHits = 0, readMisses = 0;
    for (const map of maps) for (const [kind, , , expected] of map) {
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (kind === 'get' || kind === 'has') {
        if (expected) readHits++;
        else readMisses++;
      }
    }
    return { name, domain, input, mapCount: maps.length, counts, readHits, readMisses,
      traceSha256: sha256(JSON.stringify(maps)) };
  }),
};
writeJson('config', config);

const quantile = (values, probability) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * probability) - 1] ?? null;
};
function orderedMaps(trace) {
  return trace.maps.map(operations => ({
    operations, bounds: envelope(operations), ordered: operations.some(([kind]) => kind === 'values'),
  }));
}
function runMaps(maps, variant, check) {
  let checksum = 0;
  for (const { operations, bounds, ordered } of maps) {
    checksum += replay(operations, createCache(variant, bounds, ordered), check);
  }
  return checksum;
}
const results = [];
let failures = 0;
for (const trace of traces) {
  const maps = orderedMaps(trace);
  try {
    for (const variant of versions) runMaps(maps, variant, true);
  } catch (error) {
    writeJson('correctness', { passed: false, scenario: trace.name, error: error.stack });
    throw error;
  }

  const trialsByBlock = [];
  for (let block = 0; block < blocks; block++) {
    // Rotate the measurement order each block. All variants start with one untimed
    // prime run for this scenario and each observation builds fresh maps.
    const timings = Object.fromEntries(versions.map(variant => [variant, []]));
    const order = versions.map((_, index) => versions[(block + index) % versions.length]);
    if (block % 2) order.reverse();
    for (const variant of order) {
      const expected = runMaps(maps, variant, false);
      for (let trial = 0; trial < trials; trial++) {
        const row = {
          study: 'H21', revision: environment.revision, environmentId, scenario: trace.name,
          seed: trace.input.seed ?? null, block: block + 1, trial: trial + 1, variant, phase: 'warm',
          outcome: 'completed', metrics: null,
          correctness: { passed: true, reference: 'recorded Map outcomes and insertion order when consumed' },
        };
        try {
          const start = performance.now();
          const checksum = runMaps(maps, variant, false);
          const elapsedMs = performance.now() - start;
          assert.equal(checksum, expected);
          row.metrics = { elapsedMs, checksum };
          timings[variant].push(elapsedMs);
        } catch (error) {
          row.outcome = 'failed';
          row.error = error.message;
          row.correctness.passed = false;
          failures++;
        }
        appendFileSync(rawPath, JSON.stringify(row) + '\n');
      }
    }
    trialsByBlock.push(timings);
  }
  results.push({
    scenario: trace.name,
    variants: versions.map(variant => {
      const values = trialsByBlock.flatMap(block => block[variant]);
      const ratios = trialsByBlock.map(block => {
        if (block.string.length !== trials || block[variant].length !== trials) return null;
        const candidate = quantile(block[variant], .5);
        return candidate ? quantile(block.string, .5) / candidate : null;
      }).filter(value => value !== null);
      return {
        variant, observations: values.length,
        p50ReplayMs: quantile(values, .5),
        p95ReplayMs: values.length >= 300 ? quantile(values, .95) : null,
        medianPairedRatio: quantile(ratios, .5),
        observedRatioRange: ratios.length ? [Math.min(...ratios), Math.max(...ratios)] : null,
        blocksFaster: ratios.filter(value => value > 1).length,
        measuredBlocks: ratios.length,
      };
    }),
  });
}
writeJson('correctness', { passed: failures === 0, boundaryChecks: 'passed', scenarios: results.length, failures });
writeJson('summary', {
  decision: 'inconclusive', reason: 'Standalone key trace replay does not establish a full runtime effect or allocation/retention bounds',
  fallback: 'Keep existing representations', results,
  unavailable: {
    inputToFrameMs: 'Not a browser scenario',
    p95ReplayMs: 'Null below 300 observations per variant and scenario',
    retainedBytes: 'Run separately with a memory profiler',
    endToEndMs: 'Operation traces omit compilation and meshing work outside the selected Map',
  },
});
console.log(out);
if (failures) process.exitCode = 1;

