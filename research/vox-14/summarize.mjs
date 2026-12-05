import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const tag = process.argv[2];
assert.match(tag ?? '', /^[a-z0-9][a-z0-9-]*$/);
const directory = fileURLToPath(new URL(`./results/${tag}/`, import.meta.url));
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const reference = json(join(directory, 'reference.json'));
const gradeFile = join(directory, 'grades.json');
const grades = existsSync(gradeFile) ? json(gradeFile) : null;

function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return {
    n: sorted.length, min: sorted[0],
    median: (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2,
    max: sorted.at(-1),
  };
}

function checkProfile(file) {
  const data = JSON.parse(gunzipSync(readFileSync(file)));
  assert.ok(data.nodes.length > 0);
  assert.equal(data.samples.length, data.timeDeltas.length);
}

const medians = {};
for (const mode of ['unique', 'shared', 'yield']) {
  const samples = reference.workloads.filter(row => row.requestedMode === mode);
  assert.equal(samples.length, 3);
  assert.ok(samples.every(row => row.eventDuringBuild && row.rendered === 16));
  const fields = ['inputWaitMs', 'inputToFrameMs', 'recipeMs', 'templateMs', 'mountMs', 'buildMs'];
  medians[mode] = Object.fromEntries(fields.map(field => [field, stats(samples.map(row => row[field])).median]));
}

const overhead = {};
for (const section of ['summary', 'stages', 'cpu']) {
  const rows = reference.overhead.filter(row => row.section === section);
  assert.equal(rows.length, 30);
  assert.equal(new Set(rows.map(row => row.bytes)).size, 1);
  overhead[section] = {
    bytes: rows[0].bytes, jsMs: stats(rows.map(row => row.js)), webmcpMs: stats(rows.map(row => row.webmcp)),
    differenceMs: stats(rows.map(row => row.webmcp - row.js)), webmcpSlower: rows.filter(row => row.webmcp > row.js).length,
  };
}

const sampleAttribution = reference.profiles.map(({ file, result }) => {
  checkProfile(join(directory, file));
  const { runCase, prepareTemplates, computeGreedyGeometry } = result.inclusiveSamples;
  return { file, batchSamples: runCase, templateSamples: prepareTemplates, greedySamples: computeGreedyGeometry };
});

const agents = {};
for (const mode of ['dom', 'js', 'webmcp']) {
  const rows = [];
  for (const round of [1, 2, 3]) {
    const id = `${round}-${mode}`;
    const trial = join(directory, id);
    if (!existsSync(join(trial, 'turn.json'))) continue;
    const turn = json(join(trial, 'turn.json'));
    assert.equal(turn.status, 'complete', id);
    const calls = readFileSync(join(trial, 'calls.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(calls.length, turn.toolCalls, id);
    assert.ok(calls.length <= 4 && calls.every(call => !call.error), id);
    for (const { file, imageBytes } of calls) {
      if (file?.endsWith('.gz')) checkProfile(join(trial, file));
      if (file?.endsWith('.png')) {
        const bytes = readFileSync(join(trial, file));
        assert.equal(bytes.length, imageBytes);
        assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      }
    }
    const grade = grades?.[id]?.criteria;
    if (grades) assert.ok(grade?.length === 4 && grade.every(value => typeof value === 'boolean'), id);
    rows.push({
      id, ms: turn.ms, toolCalls: calls.length, toolMs: calls.reduce((sum, call) => sum + call.ms, 0),
      inputTokens: turn.usage.input_tokens, cachedInputTokens: turn.usage.cached_input_tokens,
      outputTokens: turn.usage.output_tokens, grade,
    });
  }
  if (grades) assert.equal(rows.length, 3, mode);
  if (!rows.length) continue;
  const fields = ['ms', 'toolCalls', 'toolMs', 'inputTokens', 'cachedInputTokens', 'outputTokens'];
  agents[mode] = { rows, ...Object.fromEntries(fields.map(field => [field, stats(rows.map(row => row[field]))])) };
  if (grades) {
    agents[mode].criterionPasses = [0, 1, 2, 3].map(index => rows.filter(row => row.grade[index]).length);
    agents[mode].completeDiagnoses = rows.filter(row => row.grade.every(Boolean)).length;
  }
}

console.log(JSON.stringify({ medians, sampleAttribution, overhead, agents }, null, 2));
