import { isDeepStrictEqual } from 'node:util';
import { RecipeStore } from '../../examples/character/src/recipe-store.ts';
import { PROJECT_LIMITS } from '../../examples/character/src/review-project.ts';

export const LIMITS = Object.freeze({ stage: 3, asset: PROJECT_LIMITS.corrections, noProgress: 2 });
export const SHOULDER = Object.freeze({ x: 128, y: 188, width: 32, height: 28 });
const GAME_SHOULDER = Object.freeze({ x: 140, y: 160, width: 75, height: 80 });
export const GAME_KNIGHT_HASH = '3783feed015cea5f89fee24f871283a35778be2b05a4fa12549b77a7749366b9';
const regionFor = reference => reference.sourceHash === GAME_KNIGHT_HASH ? GAME_SHOULDER : SHOULDER;
const partId = 'left-pauldron';

// The bottom plate sets the outer bound. Keep it fixed so auto-framing cannot
// change the scale. Only the three stepped upper plates can move at the edge.
export function shoulderCommands(recipe, delta) {
  const part = recipe.parts.find(part => part.id === partId);
  return [1, 2, 3].map(shapeIndex => {
    const { min, max } = part.shapes[shapeIndex];
    return { type: 'set-box-bounds', partId, shapeIndex, min: [...min], max: [max[0] + delta, max[1], max[2]] };
  });
}

export function measure(reference, frame) {
  if (!reference.profileHash || !reference.camera || reference.profileHash !== frame.profileHash
    || !isDeepStrictEqual(reference.camera, frame.camera)
    || reference.mask.length !== 512 ** 2 || frame.mask.length !== 512 ** 2) {
    throw new Error('Incompatible front mask, camera or capture profile');
  }
  let missing = 0, excess = 0, outside = 0;
  const { x, y, width, height } = regionFor(reference);
  for (let i = 0; i < frame.mask.length; i++) {
    if (reference.mask[i] === frame.mask[i]) continue;
    const col = i % 512, row = Math.floor(i / 512);
    if (col < x || col >= x + width || row < y || row >= y + height) outside++;
    else if (reference.mask[i]) missing++;
    else excess++;
  }
  return { missing, excess, outside, error: missing + excess };
}

export function proposeShoulder(snapshot, score) {
  const delta = score.missing > score.excess ? 1 : -1;
  return {
    baseHash: snapshot.hash, partId,
    defect: delta > 0 ? 'Upper pauldron too narrow' : 'Upper pauldron too wide',
    expected: 'Reduce the shoulder mask XOR without changing the rest of the silhouette',
    commands: shoulderCommands(snapshot.recipe, delta),
  };
}

function stopReason(score, stage, asset, stalled, limits) {
  if (score.outside || (score.missing && score.excess)) return 'AmbiguousMask';
  if (score.error === 0) return 'TargetReached';
  if (stalled >= limits.noProgress) return 'NoProgress';
  if (asset >= limits.asset) return 'AssetLimit';
  if (stage >= limits.stage) return 'StageLimit';
}

// Evaluate in an isolated Studio transaction. Never mutate the last good
// project source while rendering candidates or recovering from failed shots.
async function evaluate(snapshot, proposal, reference, capture, attempt) {
  const { commands, baseHash } = proposal;
  if (!Array.isArray(commands) || !commands.length) return { reason: 'EmptyCommands' };
  if (commands.some(c => c?.type !== 'set-box-bounds')) return { reason: 'UnsupportedEdit' };
  if (![-1, 0, 1].some(dx => isDeepStrictEqual(commands, shoulderCommands(snapshot.recipe, dx)))) {
    return { reason: 'OutsideScope' };
  }
  const trial = await RecipeStore.create(snapshot.text);
  if (!trial.ok) throw new Error(JSON.stringify(trial.errors));
  const edit = await trial.store.apply(commands, baseHash);
  if (!edit.ok) return { reason: edit.errors[0].code, errors: edit.errors };
  if (edit.snapshot.hash === snapshot.hash) return { reason: 'NoChange' };
  const frame = await capture(edit.snapshot, edit.asset, 'attempt-' + attempt);
  if (frame.sourceHash !== edit.snapshot.hash) throw new Error('Candidate capture source mismatch');
  return { snapshot: edit.snapshot, evidence: frame.evidence, score: measure(reference, frame) };
}

export async function correctShoulder({ project, reference, capture, propose = proposeShoulder, limits = LIMITS }) {
  for (const [name, ceiling] of Object.entries(LIMITS)) {
    if (!Number.isInteger(limits[name]) || limits[name] < 1 || limits[name] > ceiling) {
      throw new Error('Invalid correction limit: ' + name);
    }
  }
  const initial = await RecipeStore.create(project.snapshot.source.text);
  if (!initial.ok) throw new Error(JSON.stringify(initial.errors));
  let current = initial.store.snapshot;
  const before = await capture(current, initial.asset, 'before');
  if (before.sourceHash !== current.hash) throw new Error('Initial capture source mismatch');
  let score = measure(reference, before), evidence = before.evidence, stalled = 0;
  const journal = [], start = { hash: current.hash, score, evidence };
  const finish = reason => ({
    status: reason === 'TargetReached' ? 'needs-review' : 'needs-input', reason,
    humanApproval: 'notEvaluated', visualStatus: 'notEvaluated', limits,
    attemptsUsed: project.snapshot.corrections.used, reference: reference.evidence,
    region: regionFor(reference), before: start, journal,
    after: project.snapshot.source.sha256 === current.hash ? { hash: current.hash, score, evidence }
      : { hash: project.snapshot.source.sha256, score: null, evidence: null },
  });
  while (true) {
    const { source, corrections } = project.snapshot;
    if (source.sha256 !== current.hash) return finish('SourceConflict');
    const reason = stopReason(score, journal.length, corrections.used, stalled,
      { ...limits, asset: Math.min(limits.asset, corrections.limit) });
    if (reason) return finish(reason);
    project.assertCanChange(true);
    const proposal = propose(current, score);
    const entry = { attempt: journal.length + 1, fromHash: current.hash, proposal, before: score };
    journal.push(entry);
    if (proposal.baseHash !== current.hash) {
      entry.result = 'SourceConflict';
      return finish(entry.result);
    }
    let candidate;
    try {
      candidate = await evaluate(current, proposal, reference, capture, entry.attempt);
    } catch (error) {
      candidate = { reason: 'CaptureFailed', message: error.message };
    }
    if (project.snapshot.source.sha256 !== current.hash) {
      entry.result = 'SourceConflict';
      return finish(entry.result);
    }
    const { snapshot, ...details } = candidate;
    entry.candidate = { hash: snapshot?.hash, ...details };
    const improved = snapshot && !candidate.score.outside && candidate.score.error < score.error;
    entry.result = improved ? 'Accepted' : candidate.reason ?? 'RolledBack';
    const summary = JSON.stringify({ result: entry.result, proposal });
    if (improved) {
      project.syncSource(snapshot, 'agent', summary);
      current = snapshot;
      score = candidate.score;
      evidence = candidate.evidence;
      stalled = 0;
    } else {
      project.recordAgentAttempt(summary);
      stalled++;
    }
    entry.toHash = current.hash;
    if (['UnsupportedEdit', 'OutsideScope', 'CaptureFailed'].includes(entry.result)) return finish(entry.result);
  }
}
