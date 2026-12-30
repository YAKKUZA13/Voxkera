import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import {
  createCharacterAssetTemplate,
  getCharacterTemplateFootprint,
} from '@voxkera/voxel-babylon';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const size = (value) => Buffer.byteLength(JSON.stringify(value));
function measure(scene, path) {
  const compiled = compileCharacterAssetText(readFileSync(path, 'utf8'));
  assert(compiled.ok, JSON.stringify(compiled.errors));
  const template = createCharacterAssetTemplate(scene, compiled.asset);
  try {
    const instance = template.instantiate();
    try {
      return {
        ...compiled.asset.metrics,
        triangles: instance.root.getChildMeshes().reduce((n, m) => n + m.getTotalIndices() / 3, 0),
        geometryBytes: getCharacterTemplateFootprint(template).geometryBytes,
      };
    } finally {
      instance.dispose();
    }
  } finally {
    template.dispose();
  }
}
export function reviewEdits(out, directory, sources) {
  const local = (file) => fileURLToPath(new URL(file, directory));
  const engine = new NullEngine(),
    scene = new Scene(engine);
  const results = {};
  try {
    mkdirSync(out);
    for (const [name, file] of Object.entries(sources)) {
      const change = local(name + '.json'),
        target = join(out, name + '.json');
      const cli = (cmd, ...args) =>
        JSON.parse(
          execFileSync(process.execPath, [local('../cli.mjs'), cmd, file, change, ...args], {
            encoding: 'utf8',
          }),
        );
      const { estimate } = cli('estimate');
      const { report } = cli('bake', target);
      const compared = cli('compare', target);
      assert(compared.exact);
      assert.deepEqual(compared.report, report);
      assert.deepEqual(report.steps, estimate.steps);
      assert.deepEqual(report.delta, { missing: 0, extra: 0, recolored: 0 });
      const source = read(file),
        recipe = read(target);
      const { range, operations } = read(change);
      const shapes = (r) => r.parts.find((p) => p.id === range.part).shapes;
      const replacement = shapes(recipe).splice(
        range.start,
        report.replacement.boxes,
        ...shapes(source).slice(range.start, range.start + range.count),
      );
      assert.deepEqual(recipe, source);
      for (const loft of report.loftConnectivity ?? []) assert.equal(loft.components, 1, name);
      const min = [0, 1, 2].map((i) => Math.min(...replacement.map((b) => b.min[i])));
      const max = [0, 1, 2].map((i) => Math.max(...replacement.map((b) => b.max[i])));
      results[name] = {
        report,
        dimensions: min.map((x, i) => max[i] - x + 1),
        operationBytes: size(operations),
        boxBytes: size(replacement),
        before: measure(scene, file),
        after: measure(scene, target),
      };
      assert.equal(scene.meshes.length + scene.transformNodes.length + scene.geometries.length, 0);
      const r = results[name];
      console.log(
        name,
        r.dimensions.join('x'),
        r.operationBytes,
        r.boxBytes,
        report.replacement,
        report.sourceBytes,
        report.recipeBytes,
        r.before,
        r.after,
      );
    }
    writeFileSync(join(out, 'verified.json'), JSON.stringify(results, null, 2) + '\n', {
      flag: 'wx',
    });
  } finally {
    scene.dispose();
    engine.dispose();
  }
}
