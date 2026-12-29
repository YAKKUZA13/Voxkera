import * as engine from '@voxkera/engine-recipe';
import { geometryCost } from '../../../skills/voxkera-assets/scripts/geometry-cost.mjs';

import { compileCharacterAsset } from '@voxkera/voxel-core';
import { inspectContacts } from '../../../skills/voxkera-assets/scripts/contacts.mjs';
import { parseDesign } from './schema.mjs';
import { grid, batches } from './grid.mjs';
import { torso, section, robe, helmet, palette, segment, weapon } from './sculpt.mjs';
import { bossClips } from './motion.mjs';

const { CHARACTER_LIMITS: limits, loadCharacterRecipe } = engine;

// Optional repository-side painter. No executable hooks are accepted in JSON.
export function compileDesign(input, { decorate } = {}) {
  const d = parseDesign(input);
  const parts = [],
    chains = [],
    sockets = [],
    costs = [];
  const counter = { used: 0, max: limits.voxels };
  function part(id, parent, pivot, paint) {
    counter.part = id;
    const g = grid(counter);
    paint(g);
    decorate?.({ id, parent, pivot: [...pivot], grid: g, design: d });
    // A long Z run through a skirt can span most of its height too. Cutting
    // profile runs at horizontal bands keeps the rigid batches local.
    const profile = id === 'torso' || id === 'robe';
    const shapes = g.boxes(profile ? 6 : 0);
    const size = limits.shapesPerPart;
    const groups = profile
      ? Array.from({ length: Math.ceil(shapes.length / size) }, (_, i) =>
          shapes.slice(i * size, (i + 1) * size),
        )
      : batches(shapes, size);
    if (parts.length + groups.length > limits.parts)
      throw new Error(
        'Part budget exceeded at ' + id + '. Shorten paths or reduce surface detail.',
      );
    groups.forEach((batch, i) => {
      const owner = i ? id : parent;
      parts.push({
        id: i ? id + '_' + i : id,
        ...(owner ? { parent: owner } : {}),
        pivot,
        shapes: batch,
      });
    });
    costs.push({ id, shapes: shapes.length, parts: groups.length });
  }
  part('torso', null, [0, d.coreY, 0], (g) => {
    const position = torso(g, d);
    sockets.push({ id: 'core', part: 'torso', position });
  });
  if (d.robe) part('robe', 'torso', [0, d.torso[0][0], 0], (g) => robe(g, d));
  part('helm', 'torso', [0, d.torso.at(-1)[0], 0], (g) => helmet(g, d));
  for (const l of d.limbs)
    for (const sign of l.pair ? [1, -1] : [1]) {
      const name = 'limb_' + l.id + (sign > 0 ? '_a' : '_b');
      const points = l.path.map(([x, y, z]) => [x * sign, y, z]);
      const [x, y, z] = points[0];
      const [, w, depth] = section(d.torso, y);
      // A bridge from the torso interior to the artist's shoulder also
      // fixes a gap when the first control point lies just outside the shell.
      const anchor = [
        Math.sign(x) * Math.min(Math.abs(x), w),
        y,
        Math.sign(z) * Math.min(Math.abs(z), Math.floor(depth / 2)),
      ];
      const chain = { parts: [], sign: Math.sign(x) || sign, kind: l.kind };
      const radius = (i) =>
        Math.max(
          l.kind === 'arm' ? 1 : 0,
          Math.round(l.radius * (1 - ((l.kind === 'arm' ? 0.36 : 1) * i) / (points.length - 1))),
        );
      for (let i = 1; i < points.length; i++) {
        const id = name + '_' + i;
        const a = points[i - 1],
          b = points[i];
        part(id, chain.parts.at(-1) ?? 'torso', i === 1 ? anchor : a, (g) => {
          if (i === 1) g.stroke(anchor, a, l.radius, l.radius, 'armor');
          segment(
            g,
            a,
            b,
            radius(i - 1),
            radius(i),
            l.kind,
            i > 1 || l.kind === 'arm',
            i === points.length - 1,
          );
        });
        chain.parts.push(id);
      }
      chains.push(chain);
      const item = sign === 1 ? l.weapon : l.opposite;
      if (item) {
        const grip = points.at(-1),
          owner = chain.parts.at(-1);
        sockets.push({ id: name + '_grip', position: grip, part: owner });
        part(name + '_gear', owner, grip, (g) => weapon(g, grip, item, chain.sign));
      }
    }
  const budget = {
    maxVoxels: limits.voxels,
    maxCandidateCells: limits.candidateCells,
    maxMeshingCells: limits.meshingCells,
  };
  const recipe = {
    kind: 'character',
    formatVersion: 1,
    id: d.id,
    palette: palette(d.palette),
    parts,
    sockets,
    budget,
    quality: {
      criticalFeatures: d.features,
      requiredViews: ['front', 'side', 'back', 'three-quarter'],
    },
    clips: bossClips(chains, d.torso.at(-1)[0] + 2 * d.helm.radius + d.helm.crown),
  };
  const loaded = loadCharacterRecipe(JSON.stringify(recipe));
  if (!loaded.ok)
    throw new Error(
      JSON.stringify({ issues: loaded.errors.slice(0, 5), cost: geometryCost(parts, engine) }),
    );
  const compiled = compileCharacterAsset(loaded.recipe);
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors.slice(0, 5)));
  const { character, metrics } = compiled.asset;
  return {
    character,
    recipe: loaded.recipe,
    report: {
      id: d.id,
      metrics,
      costs,
      contacts: inspectContacts(character),
      visualReview: 'notEvaluated',
    },
  };
}

// Use compiler ownership data, never infer merge permission from name suffixes.
export function rigidDesignLeaves(report) {
  return report.costs.flatMap(({ id, parts }) =>
    Array.from({ length: parts - 1 }, (_, i) => id + '_' + (i + 1)),
  );
}
