import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import {
  createCharacterAssetTemplate,
  getCharacterTemplateFootprint,
} from '@voxkera/voxel-babylon';
import { compileEdit } from '../compiler.mjs';
import { inspectBlade, sampleContacts } from './contact.mjs';

export const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
export const source = read('../../ai-native/boss-lab/5-astra/first.json');
export const hash = (data) => createHash('sha256').update(data).digest('hex');
const names = ['original', 'crescent', 'hook'];
const blade = (r) => r.parts.find((p) => p.id === 'blade-dawn').shapes;
function checkUnedited(text, count) {
  const base = JSON.parse(source),
    r = JSON.parse(text);
  assert.equal(r.parts.length, 128);
  assert(r.parts.every((p) => p.shapes.length <= 64));
  assert.equal(r.clips.length, 8);
  assert.equal(r.sockets.length, 10);
  assert.equal(
    r.clips.filter(
      (c) => c.id.startsWith('boss-') && c.events.some((e) => e.id === 'impact' && e.time === 0.5),
    ).length,
    4,
  );
  if (count) blade(r).splice(0, count, ...blade(base).slice(0, 26));
  assert.deepEqual(r, base);
}
async function rejected() {
  const over = read('rejected/over-budget.json'),
    bad = await compileEdit(source, over);
  assert.equal(bad.ok, false);
  assert.deepEqual(
    bad.errors.map((e) => [e.code, e.value, e.limit]),
    [['ShapeBudget', 30, 28]],
  );
  const split = read('rejected/disconnected.json'),
    result = await compileEdit(source, split);
  assert(result.ok);
  const { summary } = inspectBlade(compileCharacterAssetText(result.text).asset);
  assert.equal(summary.combinedComponents, 3);
  assert.equal(summary.overlap, 10);
  return {
    overBudget: { editSha256: hash(over), errors: bad.errors },
    disconnected: { editSha256: hash(split), recipeSha256: hash(result.text), ...summary },
  };
}
const median = (xs) => Number(xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)].toFixed(3));
export async function audit(repeats = 1) {
  const results = {},
    engine = new NullEngine(),
    scene = new Scene(engine);
  const timings = new Map(names.map((name) => [name, { bake: [], compileV1: [], template: [] }]));
  let reference;
  try {
    // Warm up all three models before measuring. Rotate the first model in each round.
    for (let i = repeats > 1 ? -1 : 0; i < repeats; i++) {
      const pivot = Math.max(i, 0) % names.length;
      for (const name of [...names.slice(pivot), ...names.slice(0, pivot)]) {
        const edit = name === 'original' ? null : read(name + '.json');
        const samples = timings.get(name);
        const start = performance.now();
        const baked = edit ? await compileEdit(source, edit) : { ok: true, text: source };
        assert(baked.ok, JSON.stringify(baked.errors));
        const compiledAt = performance.now();
        const { text, report } = baked;
        const compiled = compileCharacterAssetText(text);
        assert(compiled.ok);
        const { asset } = compiled;
        const templateAt = performance.now();
        const template = createCharacterAssetTemplate(scene, asset, {
          origin: 'ground',
          targetHeight: 3,
        });
        const end = performance.now();
        try {
          if (i < 0) continue;
          if (edit) samples.bake.push(compiledAt - start);
          samples.compileV1.push(templateAt - compiledAt);
          samples.template.push(end - templateAt);
          if (i > 0) {
            assert.equal(hash(text), results[name].sha256);
            continue;
          }
          checkUnedited(text, report?.replacement.boxes);
          const rig = template.instantiate();
          try {
            const { report: contact, sockets } = sampleContacts(asset, rig, reference);
            reference ??= sockets;
            results[name] = {
              sha256: hash(text),
              bytes: Buffer.byteLength(text),
              editBytes: edit ? Buffer.byteLength(edit) : 0,
              export: report,
              metrics: asset.metrics,
              bladeShapes: blade(asset.recipe).length,
              shapes: asset.recipe.parts.reduce((n, p) => n + p.shapes.length, 0),
              triangles: rig.root.getChildMeshes().reduce((n, m) => n + m.getTotalIndices() / 3, 0),
              geometryBytes: getCharacterTemplateFootprint(template).geometryBytes,
              contact,
            };
          } finally {
            rig.dispose();
          }
        } finally {
          template.dispose();
          assert.equal(
            scene.meshes.length + scene.transformNodes.length + scene.geometries.length,
            0,
          );
        }
      }
    }
    for (const [name, samples] of timings) {
      results[name].medianMs = Object.fromEntries(
        Object.entries(samples)
          .filter(([, xs]) => xs.length)
          .map(([key, xs]) => [key, median(xs)]),
      );
    }
    return { node: process.version, repeats, results, rejected: await rejected() };
  } finally {
    scene.dispose();
    engine.dispose();
  }
}
