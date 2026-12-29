import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { decodePng } from '../scripts/png-visual-gate.cjs';
import { reviewDesign, verifyReview } from '../scripts/ai-native/design/v2/visual/index.mjs';
import { compileDesign } from '../scripts/ai-native/design/compile.mjs';
import { sha } from '../scripts/ai-native/design/v2/visual/evidence.mjs';

const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const temp = mkdtempSync(join(tmpdir(), 'visual-test-'));
const root = process.argv[2] ?? temp;
const fixture = (name) => read('skills/voxkera-assets/assets/design/visual/' + name + '.json');
const plan = fixture('moth.plan');
const base = fixture('reed');
const target = fixture('moth.target');

async function capture(name, source, goal) {
  const out = join(root, name);
  const input = structuredClone({ base: source, plan, target: goal });
  const before = structuredClone(input);
  let calls = 0;
  const compile = (d) => {
    calls++;
    return compileDesign(d);
  };
  const run = await reviewDesign({ ...input, compile, out });
  assert.deepEqual(input, before);
  assert.equal(calls, 2 * (1 + run.summary.attempts));
  return run.design;
}

// Separate implementation for the ROIs. No scores, masks or decision functions from the loop.
function width(dir, frames, { view, box: [l, t, r, b] }) {
  const { pixels, channels, width } = decodePng(readFileSync(join(dir, frames, view + '.png')));
  let count = 0;
  for (let y = t; y < b; y++)
    for (let x = l; x < r; x++) {
      const i = channels * (y * width + x);
      if (
        width === 960
          ? pixels[i] - pixels[i + 1] <= 11
          : [0, 1, 2].some((k) => Math.abs(pixels[i + k] - pixels[k]) >= 13)
      )
        count++;
    }
  assert(count > 0);
  return count / (b - t);
}

async function inspect(name) {
  const out = join(root, name);
  const { summary } = await verifyReview({ out });
  const t = read(join(out, 'target.json'));
  assert.equal(summary.humanApproval, 'notEvaluated');
  assert(summary.attempts <= 3);
  const all = summary.history;
  let best = 0;
  for (const h of all) {
    if (!h.frames) {
      assert(h.reasons.length && h.decision === 'rollback');
      continue;
    }
    const png = (band) => width(out, h.frames, band);
    const [a, b] = t.regions.map(png);
    const score = t.metric === 'ratio' ? a / b : Math.min(a, b);
    const distance = Math.max(0, t.range[0] - score, score - t.range[1]);
    assert.equal(h.measured.value, score);
    assert.equal(h.measured.error, distance);
    const safe = t.guards.every((band) => {
      const measured = png(band);
      return band.range[0] <= measured && measured <= band.range[1];
    });
    const game = read(join(out, h.frames, 'report.json'));
    assert.equal(game.sha256, sha(readFileSync(join(out, String(h.index), 'recipe.json'))));
    const motion = read(join(out, all[0].frames, 'report.json')).preview.motion;
    const floorSafe = Object.entries(motion).every(
      ([k, v]) => game.preview.motion[k].minFloorPct >= v.minFloorPct,
    );
    if (
      safe &&
      floorSafe &&
      all[0].measured.error - distance >= t.minGain &&
      distance < all[best].measured.error
    )
      best = h.index;
  }
  assert.equal(summary.selected, best);
  assert.equal(sha(readFileSync(join(out, 'recipe.json'))), all[best].model.sha256);
  return summary;
}

try {
  if (!process.argv[2]) {
    const accepted = await capture('positive', base, target);
    await capture('control', accepted, target);
    await capture('profile', base, fixture('moth.flat'));
    await assert.rejects(capture('error', fixture('moth'), fixture('moth.empty')), /empty region/);
  }
  const positive = await inspect('positive');
  assert.equal(positive.status, 'improved');
  assert(positive.selected > 0);
  const control = await inspect('control');
  assert.equal(control.status, 'control');
  assert.equal(control.attempts, 0);
  assert.equal(control.hashes['recipe.json'], positive.hashes['recipe.json']);
  const profile = await inspect('profile');
  assert.equal(profile.status, 'exhausted');
  assert(
    profile.history.some(
      (h) =>
        h.measured?.error === 0 &&
        h.decision === 'rollback' &&
        h.reasons.length === 1 &&
        h.reasons[0].includes('side guard'),
    ),
  );
  assert.match(read(join(root, 'error', 'failure.json')).error, /empty region/);
  assert(!existsSync(join(root, 'error', 'summary.json')));
  assert(!existsSync(join(root, 'error', 'recipe.json')));
  for (const d of ['queen', 'colossus', 'moth', 'regression']) {
    if (existsSync(join(root, d))) await inspect(d);
  }
  // Only corrupt metadata in disposable copies. Keep all game PNGs untouched.
  const copy = join(temp, 'tamper');
  cpSync(join(root, 'control'), copy, { recursive: true });
  const summaryFile = join(copy, 'summary.json');
  const falseHistory = read(summaryFile);
  falseHistory.history[0].measured.value++;
  writeFileSync(summaryFile, JSON.stringify(falseHistory, null, 2) + '\n');
  await assert.rejects(verifyReview({ out: copy }), /History mismatch/);
  await assert.rejects(
    verifyReview({
      out: copy,
      expectedSha256: sha(readFileSync(join(root, 'control', 'summary.json'))),
    }),
    /Summary hash/,
  );
  const file = join(copy, 'reference/1/report.json');
  writeFileSync(file, JSON.stringify({ ...read(file), sha256: 'wrong' }));
  await assert.rejects(verifyReview({ out: copy }), /Game recipe hash/);
  console.log(
    'PASS gameplay captures, independent pixel counts, decisions, replay and tamper checks',
  );
} finally {
  rmSync(temp, { recursive: true, force: true });
}
