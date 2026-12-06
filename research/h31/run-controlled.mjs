import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createReadStream, createWriteStream, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, version } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { createGzip } from 'node:zlib';
import { root } from '../../scripts/lib.mjs';
import { policyIds } from './admission.mjs';
import { controlledAdmission as caps, controlledCases, controlledTrace, seedBase } from './fixtures.mjs';
import { simulate } from './controlled.mjs';
import { summarizeEvents, verifyEvents, distribution } from './oracle.mjs';

const options = parseArgs({ options: { smoke: { type: 'boolean' }, blocks: { type: 'string' }, output: { type: 'string' } } }).values;
const blocks = Number(options.blocks ?? (options.smoke ? 1 : 7));
assert.ok(Number.isSafeInteger(blocks) && blocks >= 1);
const base = resolve(root, options.output ?? 'artifacts/research/h31');
mkdirSync(base, { recursive: true });
const out = mkdtempSync(join(base, 'controlled-'));
const rawPath = join(out, 'trials.ndjson');
const write = (file, value) => writeFileSync(join(out, file + '.json'), JSON.stringify(value, null, 2) + '\n');
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const revision = git('rev-parse', 'HEAD');
const environment = { node: process.version, os: version(), cpu: cpus()[0]?.model, threads: availableParallelism(),
  browser: null, clock: 'Deterministic virtual milliseconds; simulator cost measured separately by host clock' };
const environmentId = digest(JSON.stringify(environment));
write('environment', { environmentId, ...environment });
write('config', { revision, dirty: git('status', '--short', '--untracked-files=normal'), blocks, seedBase, caps,
  scenarios: controlledCases, variants: policyIds, actualMeaning: 'Control matching current lane constraints, no engine runtime',
  lockedSources: Object.fromEntries(['admission.mjs', 'fixtures.mjs', 'controlled.mjs', 'run-controlled.mjs', 'oracle.mjs', 'verify.mjs']
    .map(file => [file, digest(readFileSync(new URL(file, import.meta.url)))])),
  lockfile: digest(readFileSync(join(root, 'package-lock.json'))) });
const trials = [];
for (let block = 1; block <= blocks; block++) {
  for (const [index, fixture] of controlledCases.entries()) {
    const seed = seedBase + block * 131 + index * 257, offered = controlledTrace(fixture, seed);
    const traceId = digest(JSON.stringify(offered));
    const order = policyIds.map((_, index) => policyIds[(block - 1 + index) % policyIds.length]);
    for (const variant of order) {
      const row = { study: 'H31', revision, environmentId, scenario: fixture.id, seed, block, trial: 1,
        variant: variant === 'actual' ? 'current-shape' : variant, traceId, phase: 'virtual', outcome: 'completed' };
      try {
        const began = performance.now();
        const result = simulate(variant, fixture, offered);
        const simulatorWallMs = performance.now() - began;
        const proof = verifyEvents(result.events, offered, { maxActive: caps.maxActive,
          ...(variant === 'multi-resource' ? { readySlots: caps.readySlots, readyBytes: caps.readyBytes } : {}) });
        assert.equal(result.state.admission.waiting + result.state.admission.active + result.state.owned.slots, 0);
        const metrics = {
          ...summarizeEvents(result.events), simulatorWallMs, peaks: result.peaks, recoveryMs: result.recoveryMs,
          overcommitSamples: result.overcommitSamples, overcommitDurationMs: result.overcommitDurationMs,
          queuedDescriptorPeakBytes: result.state.admission.peakWaitingDescriptorBytes,
          accountingCalls: result.state.admission.accountingCalls,
        };
        trials.push({ ...row, metrics, correctness: proof });
        appendFileSync(rawPath, JSON.stringify({ ...row, metrics, correctness: proof, offered, ...result }) + '\n');
      } catch (error) {
        const failure = { ...row, outcome: 'failed', error: error.stack, correctness: { passed: false } };
        trials.push(failure);
        appendFileSync(rawPath, JSON.stringify({ ...failure, offered }) + '\n');
        process.exitCode = 1;
      }
    }
  }
}

const cases = controlledCases.map(fixture => {
  const valid = trials.filter(row => row.scenario === fixture.id && row.outcome === 'completed');
  return {
    scenario: fixture.id,
    variants: ['current-shape', ...policyIds.slice(1)].map(variant => {
      const rows = valid.filter(row => row.variant === variant);
      const pairs = rows.flatMap(row => {
        const baseline = valid.find(item => item.variant === 'current-shape' && item.block === row.block);
        assert.equal(baseline.traceId, row.traceId);
        return row.metrics.peaks.accountedBytes > 0 ? [baseline.metrics.peaks.accountedBytes / row.metrics.peaks.accountedBytes] : [];
      });
      const sample = f => distribution(rows.map(row => f(row.metrics)).filter(Number.isFinite));
      return { variant, pairs: pairs.length, completedBlocks: rows.length, peakAccountedBytes: sample(m => m.peaks.accountedBytes),
        pairedPeakRatio: distribution(pairs), wonBlocks: pairs.filter(value => value > 1).length,
        usefulThroughput: sample(m => m.usefulThroughput), requiredCompletion: sample(m => m.requiredCompletionFraction),
        overcommitDurationMs: sample(m => m.overcommitDurationMs), peakOvercommitBytes: sample(m => m.peaks.overcommitBytes),
        requiredP95: sample(m => m.requiredReadyMs.p95), recoveryMs: sample(m => m.recoveryMs),
        accountingCalls: sample(m => m.accountingCalls), simulatorWallMs: sample(m => m.simulatorWallMs) };
    }),
  };
});
write('summary', { completed: trials.filter(row => row.outcome === 'completed').length, offered: trials.length, cases,
  unavailable: { realGpu: 'This is a deterministic state machine control', realFrameOrInput: 'See browser actual and variants',
    rss: 'Only logical domains tracked', simulatorWallMs: 'Includes state transitions, event logging and in-memory oracle event construction' } });
await pipeline(createReadStream(rawPath), createGzip(), createWriteStream(rawPath + '.gz'));
console.log(out);

