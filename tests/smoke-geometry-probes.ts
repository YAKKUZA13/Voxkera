import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { geometryProbes, generatedGeometryReferences } from '../scripts/ai-native/geometry-probes.mjs';
assert.equal(geometryProbes.probeVersion, 1); assert.equal(geometryProbes.probes.length, 10);
assert.equal(new Set(geometryProbes.probes.map((probe: { id: string }) => probe.id)).size, 10);
for (const probe of geometryProbes.probes) {
  assert.match(probe.id, /^[a-z-]+$/);
  if (probe.candidate === 'tapered-sweep') {
    assert.ok(probe.knots.length >= 2 && probe.knots.length <= 32);
    for (const knot of probe.knots) { assert.equal(knot.length, 4); assert.ok(knot.every(Number.isFinite)); assert.ok(knot[3] > 0); }
  } else { assert.equal(probe.candidate, 'extruded-profile'); assert.ok(probe.polygon.length >= 3); assert.ok(probe.depth > 0); }
}
for (const [file, svg] of Object.entries(generatedGeometryReferences())) assert.equal(readFileSync(`tests/ai-native/geometry/references/${file}`, 'utf8'), svg);
const recipe = JSON.parse(readFileSync('tests/fixtures/warden.json', 'utf8'));
for (const kind of ['tapered-sweep', 'extruded-profile']) {
  const candidate = structuredClone(recipe); candidate.parts[0].shapes = [{ kind, color: recipe.palette[0].id }];
  assert.equal(loadCharacterRecipe(JSON.stringify(candidate)).ok, false, 'Experimental geometry must not enter strict Character v1');
}
console.log('PASS ten owned geometry probes: deterministic references, bounded definitions and strict v1 rejection of proposed shapes');
