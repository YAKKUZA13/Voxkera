import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { inspectContacts } from '../../../../../skills/voxkera-assets/scripts/contacts.mjs';
import { measureForm } from '../../../check-form.mjs';
import { camera, clips } from './pixels.mjs';

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function rig(recipe, design) {
  const core = recipe.sockets.find((s) => s.id === 'core');
  const includes = (id, p) =>
    recipe.parts.some(
      (part) =>
        (part.id === id || part.id.startsWith(id + '_')) &&
        part.shapes.some((s) => p.every((v, i) => v >= s.min[i] && v <= s.max[i])),
    );
  assert(
    core?.part === 'torso' && core.position[1] === design.coreY && includes('torso', core.position),
    'Invalid core',
  );
  const grips = recipe.sockets.filter((s) => s.id.endsWith('_grip'));
  assert.equal(
    grips.length,
    design.limbs.reduce((n, l) => n + Number(!!l.weapon) + Number(!!l.opposite), 0),
    'Grip count',
  );
  for (const { id, position, part } of grips) {
    const gear = recipe.parts.find((p) => p.id === id.replace(/_grip$/, '_gear'));
    assert(
      gear?.parent === part &&
        same(gear.pivot, position) &&
        includes(gear.id, position) &&
        includes(part, position),
      id + ' detached',
    );
    assert(
      recipe.clips.every(
        (c) => c.tracks.some((t) => t.part === part) && !c.tracks.some((t) => t.part === gear.id),
      ),
      id + ' animation',
    );
  }
  assert.deepEqual(recipe.clips.map((c) => c.id).sort(), [...clips].sort());
  for (const c of recipe.clips) {
    assert.equal(c.loop, ['idle', 'walk'].includes(c.id));
    if (c.id.startsWith('boss-')) {
      assert.equal(c.duration, 1);
      assert.deepEqual(c.events, [{ id: 'impact', time: 0.5 }]);
    } else assert(!c.events?.some((e) => e.id === 'impact'));
  }
}

export function build(design, plan, compile, original) {
  const once = () => {
    const input = structuredClone(design);
    const result = compile(input);
    assert(same(input, design), 'Compiler changed its input');
    assert(result?.recipe, 'Expected synchronous compiler returning {recipe}');
    return JSON.stringify(result.recipe) + '\n';
  };
  const text = once();
  assert(text === once(), 'Nondeterministic recipe');
  const bytes = Buffer.byteLength(text);
  assert(bytes <= 1000000, 'Recipe exceeds 1 MB');
  const loaded = loadCharacterRecipe(text);
  assert(loaded.ok, JSON.stringify(loaded.errors?.slice(0, 3)));
  const parsed = compileCharacterAssetText(text);
  assert(parsed.ok, JSON.stringify(parsed.errors?.slice(0, 3)));
  const { recipe, character, metrics } = parsed.asset;
  assert.equal(recipe.id, design.id);
  rig(recipe, design);
  const form = measureForm(character, plan);
  const problems = form.warnings.map((w) => 'plan ' + w.path);
  const contacts = inspectContacts(character);
  if (contacts.components !== 1) problems.push('disconnected');
  if (original) {
    if (!same(recipe.sockets, original.recipe.sockets)) problems.push('sockets changed');
    if (!same(recipe.clips, original.recipe.clips)) problems.push('clips changed');
    if (original.stats.sha256 === sha(text)) problems.push('unchanged recipe');
  }
  const shapes = recipe.parts.reduce((n, p) => n + p.shapes.length, 0);
  return {
    text,
    recipe,
    stats: { sha256: sha(text), bytes, metrics, shapes, form, contacts },
    problems,
  };
}

export function checkReport(report, file, model, initial) {
  const { preview, combat } = report;
  const { stats, recipe } = model;
  assert(report.ok === true && report.file === file && report.id === recipe.id, 'Wrong capture');
  assert.equal(report.sha256, stats.sha256, 'Game recipe hash mismatch');
  assert.deepEqual(report.metrics, stats.metrics);
  assert.equal(report.shapes, stats.shapes);
  assert(
    report.browser &&
      combat.revision &&
      combat.role === camera.combat.role &&
      combat.seed === camera.combat.seed,
    'Wrong scenario',
  );
  assert(
    combat.clip === 'boss-slam' && Number.isFinite(combat.poseDelta) && combat.poseDelta > 0.001,
    'Frozen attack',
  );
  assert.deepEqual(combat.remaining, { instances: 0, meshes: 0, materials: 0, nodes: 0 });
  for (const [sourceId, targetId, tick] of [
    ['player', 'boss', 20],
    ['boss', 'player', 96],
  ]) {
    assert(
      combat.damage.some(
        (d) =>
          d.kind === 'DamageDealt' &&
          d.sourceId === sourceId &&
          d.targetId === targetId &&
          d.tick === tick &&
          d.amount > 0,
      ),
      'Missing damage',
    );
  }
  assert(
    preview.size.length === 3 &&
      preview.size.every((x) => Number.isFinite(x) && x > 0) &&
      Number.isFinite(preview.restFloor),
    'Bad dimensions',
  );
  const problems = [];
  if (initial) {
    assert(
      report.browser === initial.browser && combat.revision === initial.combat.revision,
      'Capture configuration changed',
    );
    if (!same(preview.size, initial.preview.size)) problems.push('framing changed');
    if (preview.restFloor < initial.preview.restFloor) problems.push('rest floor');
  }
  for (const id of clips) {
    const m = preview.motion[id],
      prior = initial?.preview.motion[id];
    assert(
      Number.isInteger(m.changedParts) &&
        m.changedParts > 0 &&
        Number.isFinite(m.minFloorPct) &&
        Number.isFinite(m.maxFloorPct) &&
        m.minFloorPct <= m.maxFloorPct,
      id + ' motion',
    );
    if (prior) {
      if (m.changedParts < prior.changedParts) problems.push(id + ' lost movement');
      if (m.minFloorPct < prior.minFloorPct)
        problems.push(id + ' floor ' + prior.minFloorPct + ' -> ' + m.minFloorPct);
    }
  }
  return problems;
}
