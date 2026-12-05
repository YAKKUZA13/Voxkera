import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyze, verifyIntervention } from './analyze.mjs';
import { judge } from './judge.mjs';
import { budget, directory, hash, modes } from './protocol.mjs';
import { resultsRoot } from './result-path.mjs';

const root = resultsRoot;
const held = join(root, 'held-out');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const freeze = json(join(root, 'freeze.json'));
for (const [file, digest] of Object.entries(freeze.fingerprints)) assert.equal(hash(readFileSync(join(directory, file))), digest, file);
const corpus = json(join(held, 'manifest.json'));
const parity = json(join(held, 'parity.json'));
assert.equal(parity.samples.length, 3 * corpus.cases.length);
const observations = new Map(corpus.cases.map(row => [row.id, json(join(held, `${row.id}.json`))]));
const reviewPath = join(held, 'adjudication.json');
const reviews = existsSync(reviewPath) ? json(reviewPath) : {};
const checkedReviews = new Set();

function stats(values) {
  const sorted = values.filter(Number.isFinite).toSorted((a, b) => a - b);
  const n = sorted.length;
  return n ? { n, min: sorted[0], median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    max: sorted.at(-1) } : { n: 0 };
}

const deterministic = [...observations.values()].map(row => {
  const actual = analyze(row.reports);
  return { id: row.id, expected: row.family, observed: verifyIntervention(row), actual, full: actual.family === row.family };
});

const rows = freeze.schedule.map(trial => {
  const { caseId, mode } = trial;
  const path = join(held, 'trials', `${caseId}-${mode}`);
  const target = join(path, 'turn.json');
  const expected = observations.get(caseId);
  if (!existsSync(target)) return { ...trial, expected: expected.family, valid: false, outcome: 'missing' };
  const response = json(target);
  const trace = join(path, 'calls.ndjson');
  const calls = existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  for (const call of calls) {
    if (!call.report) continue;
    const report = expected.reports[call.window];
    assert.deepEqual(call.report, mode === 'dom' ? { overview: report.overview } : report);
    assert.equal(call.bytes, Buffer.byteLength(JSON.stringify(call.report)));
    if (call.filename) {
      const png = readFileSync(join(path, call.filename));
      assert.equal(png.byteLength, call.imageBytes);
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    }
  }
  const valid = response.valid && response.calls.length > 0 && response.calls.length <= budget.calls && calls.length === response.calls.length;
  const grade = judge(expected.family, response.answer, calls);
  const reviewId = `${caseId}-${mode}`;
  const review = reviews[reviewId];
  if (review) {
    checkedReviews.add(reviewId);
    assert.ok(valid && review.reason.length > 10, reviewId);
    assert.ok(review.grounded === undefined || grade.exact.length >= 2, reviewId);
  }
  const correct = valid && (review?.correct ?? grade.correct);
  const grounded = valid && (review?.grounded ?? grade.grounded);
  const errors = calls.filter(call => call.error).length;
  return { ...trial, expected: expected.family, valid, outcome: valid ? 'scored' : 'incomplete', errors,
    answer: response.answer, ...grade, autoCorrect: valid && grade.correct, autoFull: valid && grade.full,
    correct, grounded, full: correct && grounded, review,
    ms: response.ms, calls: response.calls.length, toolMs: calls.reduce((sum, call) => sum + (call.totalMs ?? 0), 0),
    inputTokens: response.usage?.input_tokens, cachedInputTokens: response.usage?.cached_input_tokens,
    outputTokens: response.usage?.output_tokens, reasoningTokens: response.usage?.reasoning_output_tokens,
    promptBytes: response.promptBytes, schemaBytes: response.schemaBytes, responseBytes: calls.reduce((sum, call) => sum + (call.bytes ?? 0), 0),
    imageBytes: calls.reduce((sum, call) => sum + (call.imageBytes ?? 0), 0),
  };
});
assert.equal(checkedReviews.size, Object.keys(reviews).length);

function aggregate(group) {
  const valid = group.filter(row => row.valid);
  const fields = ['ms', 'toolMs', 'calls', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens',
    'promptBytes', 'schemaBytes', 'responseBytes', 'imageBytes'];
  return { assigned: group.length, valid: valid.length, incomplete: group.length - valid.length,
    correct: valid.filter(row => row.correct).length, grounded: valid.filter(row => row.grounded).length,
    full: valid.filter(row => row.full).length, autoFull: valid.filter(row => row.autoFull).length,
    toolErrors: group.reduce((sum, row) => sum + (row.errors ?? 0), 0),
    ...Object.fromEntries(fields.map(field => [field, stats(valid.map(item => item[field]))])),
  };
}
const byMode = Object.fromEntries(modes.map(mode => [mode, aggregate(rows.filter(row => row.mode === mode))]));
const configs = [...new Set(rows.map(row => `${row.model}/${row.effort}`))];
const byProfile = Object.fromEntries(configs.map(config => [config, aggregate(rows.filter(row => `${row.model}/${row.effort}` === config))]));
const paired = Object.fromEntries([['dom', 'dom-json'], ['dom-json', 'cdp'], ['cdp', 'webmcp']].map(([a, b]) => {
  const aRows = rows.filter(row => row.mode === a);
  const bRows = new Map(rows.filter(row => row.mode === b).map(row => [row.caseId, row]));
  const pairs = aRows.filter(row => row.valid && bRows.get(row.caseId).valid).map(row => [row, bRows.get(row.caseId)]);
  return [`${a}/${b}`, { pairs: pairs.length, better: pairs.filter(([left, right]) => right.full && !left.full).length,
    worse: pairs.filter(([left, right]) => left.full && !right.full).length }];
}));
const overhead = Object.fromEntries(['dom-json', 'cdp', 'webmcp'].map(mode => [mode, stats(parity.samples.map(row => row[mode]))]));
overhead.webmcpMinusCdp = stats(parity.samples.map(row => row.webmcp - row.cdp));
console.log(JSON.stringify({ cases: observations.size, trials: rows.length, parity: parity.samples.length, deterministic,
  byMode, byProfile, paired, overhead, rows }, null, 2));
