import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseDesign } from '../../schema.mjs';
import { compileDesign } from '../../compile.mjs';
import { camera, measure, proposals, targetSchema } from './pixels.mjs';
import { build, checkReport, sha } from './evidence.mjs';

const pretty = (x) => JSON.stringify(x, null, 2) + '\n';
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const save = (path, bytes) => writeFileSync(path, bytes, { flag: 'wx' });
const stand = {
  'scripts/boss-asset-review.ts':
    '6651fe30a009e7c242aa4085475d193e223527fa2102a385116a6596f0d20956',
  'tests/e2e/boss-review/main.ts':
    '4f3d999d23bcef2f2e8ba3d444f2735d6da3ffe2feb669a2d36b8c4012942c7e',
};

async function render(gameRoot, folder, files) {
  for (const [path, expected] of Object.entries(stand))
    assert.equal(
      sha(readFileSync(join(gameRoot, path))),
      expected,
      'Unrecognised review stand ' + path,
    );
  await promisify(execFile)(
    'node_modules/.bin/tsx',
    ['scripts/boss-asset-review.ts', folder, ...files],
    { cwd: gameRoot, timeout: 300000 },
  );
}

// One decision path for fresh runs and offline verification. Replay regenerates every proposed
// design and recipe and reads the original game reports and PNGs, never cached measurements.
async function evaluate({ base, compile, plan, target, out, gameRoot, origin, replay, history }) {
  const hashes = {};
  function evidence(path) {
    const bytes = readFileSync(join(out, path));
    hashes[path] = sha(bytes);
    return bytes;
  }
  function record(path, text) {
    if (!replay) save(join(out, path), text);
    assert(sha(evidence(path)) === sha(text), 'Changed ' + path);
  }
  record('source.json', pretty(base));
  record('plan.json', pretty(plan));
  record('target.json', pretty(target));
  record('camera.json', pretty({ stand, ...camera }));
  let initial;
  function prepare({ design, edit }, index) {
    const dir = String(index);
    if (!replay) mkdirSync(join(out, dir));
    record(dir + '/design.json', pretty(design));
    const entry = { index, edit, designSha256: hashes[dir + '/design.json'], reasons: [] };
    history.push(entry);
    let model;
    try {
      model = build(design, plan, compile, initial?.model);
    } catch (e) {
      if (!index) throw e;
      entry.reasons.push('compile: ' + e.message);
      entry.decision = 'rollback';
      return;
    }
    const recipe = dir + '/recipe.json';
    record(recipe, model.text);
    entry.model = model.stats;
    entry.reasons.push(...model.problems);
    if (model.problems.length) {
      assert(index > 0, 'Invalid baseline ' + model.problems.join(', '));
      entry.decision = 'rollback';
      return;
    }
    return { design, model, recipe, entry };
  }
  async function shoot(batch, runs) {
    if (!runs.length) return;
    if (!replay)
      await render(
        gameRoot,
        join(out, batch),
        runs.map((r) => join(out, r.recipe)),
      );
    for (const [i, run] of runs.entries()) {
      const { model, entry, recipe } = run;
      const path = (entry.frames = batch + '/' + (i + 1));
      const report = (run.report = JSON.parse(evidence(path + '/report.json')));
      entry.reasons.push(...checkReport(report, join(origin, recipe), model, initial?.report));
      const { masks, result } = measure(
        target,
        (view) => evidence(path + '/' + view + '.png'),
        initial?.masks,
      );
      if (!entry.index) run.masks = masks;
      entry.measured = result;
      entry.reasons.push(...result.problems);
    }
  }

  const start = prepare({ design: base, edit: null }, 0);
  await shoot('reference', [start]);
  initial = start;
  const before = start.entry.measured;
  assert(!start.entry.reasons.length, 'Baseline outside guard: ' + start.entry.reasons.join(', '));
  start.entry.decision = 'baseline';
  const candidates = proposals(base, target, before.value)
    .map((proposal, i) => prepare(proposal, i + 1))
    .filter(Boolean);
  await shoot('candidates', candidates);
  let best = start;
  for (const run of candidates) {
    const { entry } = run;
    entry.gain = before.error - entry.measured.error;
    if (entry.gain < target.minGain) entry.reasons.push('insufficient gain');
    if (!entry.reasons.length) {
      if (entry.measured.error < best.entry.measured.error) {
        if (best !== start) {
          best.entry.decision = 'superseded';
          best.entry.reasons.push('lower error in ' + entry.index);
        }
        best = run;
      } else entry.reasons.push('no better than ' + best.entry.index);
    }
    entry.decision = run === best ? 'accepted' : 'rollback';
  }
  const selected = best.entry.index;
  const status =
    before.error === 0 ? 'control' : best.entry.measured.error === 0 ? 'improved' : 'exhausted';
  record('design.json', pretty(best.design));
  record('recipe.json', best.model.text);
  for (const [path, digest] of Object.entries(hashes))
    assert.equal(sha(readFileSync(join(out, path))), digest, 'Changed ' + path);
  const summary = {
    version: 1,
    origin,
    status,
    goalMet: status !== 'exhausted',
    improved: status === 'improved',
    selected,
    attempts: history.length - 1,
    humanApproval: 'notEvaluated',
    history,
    hashes,
  };
  return { summary, design: best.design, recipe: best.model.recipe, sha256: sha(pretty(summary)) };
}

export async function reviewDesign({
  base,
  compile = compileDesign,
  target,
  plan,
  out,
  gameRoot = process.env.ARPG_ROOT,
}) {
  const input = {
    base: parseDesign(base),
    target: targetSchema.parse(target),
    plan: structuredClone(plan),
  };
  assert(gameRoot, 'Set ARPG_ROOT to PathOfBydlo');
  out = resolve(out);
  mkdirSync(out);
  const history = [];
  try {
    const result = await evaluate({
      ...input,
      compile,
      out,
      gameRoot: resolve(gameRoot),
      origin: out,
      replay: false,
      history,
    });
    save(join(out, 'summary.json'), pretty(result.summary));
    return result;
  } catch (e) {
    save(
      join(out, 'failure.json'),
      pretty({ status: 'error', error: e.message, history, humanApproval: 'notEvaluated' }),
    );
    throw e;
  }
}

export async function verifyReview({ out, compile = compileDesign, expectedSha256 }) {
  out = resolve(out);
  const raw = readFileSync(join(out, 'summary.json'));
  if (expectedSha256 !== undefined) assert.equal(sha(raw), expectedSha256, 'Summary hash mismatch');
  const { origin, hashes } = JSON.parse(raw);
  const get = (path) => read(join(out, path + '.json'));
  const result = await evaluate({
    out,
    origin,
    compile,
    base: parseDesign(get('source')),
    target: targetSchema.parse(get('target')),
    plan: get('plan'),
    replay: true,
    history: [],
  });
  for (const [path, digest] of Object.entries(result.summary.hashes))
    assert.equal(digest, hashes[path], 'Hash mismatch ' + path);
  assert.equal(result.sha256, sha(raw), 'History mismatch');
  return result;
}
