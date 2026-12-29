// A/B of the same game capture harness in one in-memory Vite build.
// No file in the consumer checkout is modified.
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { resolve, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { bosses } from './fixtures.mjs';
import { decodePng } from '../png-visual-gate.cjs';

const [output, ...names] = process.argv.slice(2);
const standalone = names[0] === '--materials-only';
const materials = standalone || names[0] === '--materials';
if (materials) names.shift();
assert(
  output && process.env.ARPG_ROOT,
  'Usage: ARPG_ROOT=... node scripts/runtime-compiler/rigid-browser.mjs NEW_DIR [--materials|--materials-only] [cases]',
);
const game = resolve(process.env.ARPG_ROOT);
const cases = bosses(game);
if (materials) {
  // Same stock boss, isolated specular constants. No legal pair to join.
  const control = structuredClone(cases['frost-warden']);
  control.recipe.palette.forEach((p, i) => {
    p.surface = {
      emissive: [0, 0, 0],
      emissiveStrength: 0,
      ...p.surface,
      specular: [(i + 1) / 32, 0.1, 0.1],
    };
  });
  const json = JSON.stringify(control.recipe);
  control.sha256 = createHash('sha256').update(json).digest('hex');
  cases['distinct-specular'] = control;
}
const { build } = await import(pathToFileURL(join(game, 'node_modules/vite/dist/node/index.js')).href);
mkdirSync(output);
const built = await build({
  root: game,
  configFile: false,
  logLevel: 'error',
  resolve: {
    dedupe: ['@babylonjs/core'],
    alias: [
      {
        find: /^@voxkera\/voxel-babylon$/,
        replacement: resolve('packages/voxel-babylon/dist/index.js'),
      },
    ],
  },
  plugins: [
    {
      name: 'test-rigid-template',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/packages/game-client/src/presentation/characters.ts')) {
          const anchor = 'const template = createCharacterAssetTemplate(this.scene, compiled.asset, {';
          assert(code.includes(anchor));
          return (
            "import {createRigidCharacterTemplate} from '@voxkera/voxel-babylon';\n" +
            code.replace(
              anchor,
              `
    const select = (scene,asset,options) => {
      if (id !== 'frost-warden' || !globalThis.rcLeaves) return createCharacterAssetTemplate(scene,asset,options);
      const result=createRigidCharacterTemplate(scene,asset,globalThis.rcLeaves,{...options,compactMaterials:globalThis.rcCompact});
      globalThis.rcReport=result.report;
      return result.template;
    };
    const template=select(this.scene,compiled.asset,{`,
            )
          );
        }
        if (id.endsWith('/tests/e2e/boss-review/main.ts')) {
          assert(code.includes('renderer.render(true);'));
          return code.replace(
            'renderer.render(true);',
            `
     globalThis.rcDraw=0;
     engine._drawCalls.fetchNewFrame();
     renderer.render(true);
     globalThis.rcFrames[name]=globalThis.rcDraw;
     const meshes=root.getChildMeshes();
     globalThis.rcCounters[name]={
       babylon:engine._drawCalls.current,
       meshes:meshes.length,
       ranges:meshes.reduce((n,m)=>n+m.subMeshes.length,0),
       vertices:meshes.reduce((n,m)=>n+m.getTotalVertices(),0),
       triangles:meshes.reduce((n,m)=>n+m.getTotalIndices()/3,0),
       materialSlots:meshes[0].material.subMaterials.length,
       geometryBytes:meshes.reduce((n,m)=>n+m.getVerticesDataKinds().reduce((a,k)=>a+m.getVertexBuffer(k).byteStride*m.getTotalVertices(),0)+m.getTotalIndices()*(m.geometry.getIndexBuffer().is32Bits?4:2),0)
     };`,
          );
        }
      },
    },
  ],
  build: {
    target: 'es2022',
    write: false,
    lib: { entry: join(game, 'tests/e2e/boss-review/main.ts'), name: 'BossReview', formats: ['iife'] },
  },
});
const bundle = Array.isArray(built) ? built[0] : built;
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const save = (path, x) => writeFileSync(join(output, path), JSON.stringify(x, null, 2) + '\n');
async function capture(name, item, optimized, compact = false) {
  const dir = name + (compact ? '-materials' : optimized ? '-rigid' : '-original');
  mkdirSync(join(output, dir));
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  try {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<canvas></canvas>');
    await page.evaluate(() => {
      globalThis.rcFrames = {};
      globalThis.rcCounters = {};
      for (const target of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype])
        for (const method of [
          'drawElements',
          'drawArrays',
          'drawArraysInstanced',
          'drawElementsInstanced',
        ]) {
          const fn = target[method];
          if (fn)
            target[method] = function (...args) {
              globalThis.rcDraw++;
              return fn.apply(this, args);
            };
        }
    });
    await page.addScriptTag({ content: bundle.output[0].code });
    const result = await page.evaluate(
      async ({ recipe, leaves, compact }) => {
        globalThis.rcCompact = compact;
        globalThis.rcLeaves = leaves;
        const r = await window.reviewBoss(recipe);
        return {
          ...r,
          draws: globalThis.rcFrames,
          counters: globalThis.rcCounters,
          report: globalThis.rcReport,
        };
      },
      { recipe: item.recipe, leaves: optimized ? item.leaves : null, compact },
    );
    assert.deepEqual(errors, []);
    if (optimized) assert(result.report);
    const { images, ...rest } = result;
    const expected = [
      'front',
      'back',
      'side',
      'quarter',
      'arena',
      'hit',
      'windup',
      'impact',
      'recovery',
      'clip-walk-step',
      ...item.recipe.clips.map((c) => 'clip-' + c.id),
    ];
    assert.deepEqual(Object.keys(images).sort(), expected.sort());
    assert.equal(Object.keys(result.draws).length, 5);
    assert(Object.values(result.draws).every((x) => x > 0));
    for (const [key, calls] of Object.entries(result.draws))
      assert.equal(result.counters[key].babylon, calls, key);
    save(dir + '/report.json', rest);
    for (const [key, data] of Object.entries(images))
      writeFileSync(join(output, dir, key + '.png'), Buffer.from(data, 'base64'));
    return result;
  } finally {
    await page.close();
  }
}
try {
  const rows = [];
  for (const name of names.length ? names : Object.keys(cases)) {
    const item = standalone ? { ...cases[name], leaves: [] } : cases[name];
    if (name === 'distinct-specular')
      writeFileSync(join(output, 'control.json'), JSON.stringify(item.recipe));
    const a = await capture(name, item, false),
      b = await capture(name, item, true);
    assert.deepEqual(b.preview, a.preview);
    assert.deepEqual(b.combat, a.combat);
    const differences = compare(a, b);
    const c = materials && (await capture(name, item, true, true));
    if (c) {
      assert.deepEqual(c.preview, a.preview);
      assert.deepEqual(c.combat, a.combat);
      for (const key of Object.keys(c.draws)) {
        const x = b.counters[key],
          y = c.counters[key];
        for (const field of ['vertices', 'triangles', 'meshes']) assert.equal(y[field], x[field]);
        assert.equal(x.ranges, c.report.materials.originalRanges);
        assert.equal(y.ranges, c.report.materials.compactRanges);
        assert.equal(y.geometryBytes - x.geometryBytes, c.report.materials.uvBytes);
        assert(c.draws[key] <= b.draws[key]);
      }
    }
    if (c && name === 'distinct-specular') {
      assert.deepEqual(c.draws, b.draws);
      assert.deepEqual(c.counters, b.counters);
    }
    if (standalone) assert.deepEqual(a.counters, b.counters);
    const addedDifferences = c && compare(b, c);
    const row = {
      name,
      sha256: item.sha256,
      standalone,
      frames: Object.keys(a.images).length,
      exact: Object.keys(differences).length === 0,
      merged: b.report.merged.length,
      before: a.draws,
      after: b.draws,
      differences,
      ...(c && {
        compact: c.draws,
        ranges: c.report.materials,
        addedDifferences,
        originalToCompact: compare(a, c),
        counters: [a.counters, b.counters, c.counters],
      }),
    };
    console.log(name, a.draws.impact, b.draws.impact, c?.draws?.impact, addedDifferences);
    rows.push(row);
    save('summary.json', { browser: browser.version(), backend: 'SwiftShader', rows });
    if (Object.keys(differences).length || (c && Object.keys(addedDifferences).length))
      process.exitCode = 1;
  }
} finally {
  await browser.close();
}

function compare(a, b) {
  const differences = {};
  for (const [key, data] of Object.entries(a.images)) {
    const left = decodePng(Buffer.from(data, 'base64')),
      right = decodePng(Buffer.from(b.images[key], 'base64'));
    assert.deepEqual(
      [left.width, left.height, left.channels],
      [right.width, right.height, right.channels],
    );
    let pixels = 0,
      max = 0;
    for (let i = 0; i < left.pixels.length; i += left.channels) {
      let delta = 0;
      for (let j = 0; j < left.channels; j++)
        delta = Math.max(delta, Math.abs(left.pixels[i + j] - right.pixels[i + j]));
      if (delta) pixels++;
      max = Math.max(delta, max);
    }
    if (pixels) differences[key] = { pixels, max };
  }
  return differences;
}
