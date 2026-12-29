// Same PathOfBydlo capture entry and adapter for both arms. Only the frost-warden
// slot changes. Zoom a frozen simulation pose through both thresholds and back.
import { chromium } from 'playwright';
import { resolve, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { bosses } from './fixtures.mjs';
import { decodePng } from '../png-visual-gate.cjs';

const [output, ...names] = process.argv.slice(2);
assert(
  output && process.env.ARPG_ROOT,
  'Usage: ARPG_ROOT=... node scripts/runtime-compiler/lod-browser.mjs NEW_DIR [cases]',
);
const game = resolve(process.env.ARPG_ROOT);
const cases = bosses(game);
const { build } = await import(pathToFileURL(join(game, 'node_modules/vite/dist/node/index.js')).href);
mkdirSync(output);
function replace(source, needle, value) {
  assert(source.includes(needle), needle);
  return source.replace(needle, value);
}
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
      name: 'paired-lod',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/packages/game-client/src/presentation/characters.ts')) {
          code = replace(
            code,
            'const template = createCharacterAssetTemplate(this.scene, compiled.asset, {',
            `
      function select(scene,asset,options){
        if(id!=='frost-warden')return createCharacterAssetTemplate(scene,asset,options);
        const start=performance.now();
        const opts={...options,compactMaterials:true};
        const {template,report}=globalThis.rcLod?createCharacterLodTemplate(scene,asset,opts):createRigidCharacterTemplate(scene,asset,[],opts);
        globalThis.rcBuild={ms:performance.now()-start,report,footprint:getCharacterTemplateFootprint(template)};
        return template;
      }
      const template=select(this.scene,compiled.asset,{`,
          );
          code = replace(
            code,
            'return template.instantiate();',
            `
        const instance=template.instantiate();
        if(id==='frost-warden')globalThis.rcRig=instance;
        return instance;`,
          );
          return (
            "import {createCharacterLodTemplate,createRigidCharacterTemplate,getCharacterTemplateFootprint} from '@voxkera/voxel-babylon';\n" +
            code
          );
        }
        if (id.endsWith('/tests/e2e/boss-review/main.ts')) {
          code = replace(code, '.getChildMeshes()', '.getChildMeshes().filter(m=>m.isEnabled())');
          code = replace(
            code,
            'camera.alpha = Math.PI * 0.38;',
            `
        for(const size of [135,72]){
          const half=height*640/(2*size);
          camera.orthoLeft=camera.orthoBottom=-half;
          camera.orthoRight=camera.orthoTop=half;
          for(const [label,alpha] of [['front',Math.PI/2],['quarter',Math.PI*.32]]){
            camera.alpha=alpha;
            camera.beta=1.4;
            scene.render();
            await scene.whenReadyAsync();
            scene.render();
            images[label+'-'+size]=png();
          }
        }
        camera.orthoLeft=camera.orthoBottom=-half;
        camera.orthoRight=camera.orthoTop=half;
        camera.alpha = Math.PI * 0.38;`,
          );
          code = replace(
            code,
            'const bones = root.getChildTransformNodes();',
            `
       const bones = root.getChildTransformNodes();
       const rig=globalThis.rcRig;
       check(root===rig.root,'Unexpected rig');
       const resident=root.getChildMeshes().map(m=>[m,m.geometry,m.geometry.getIndexBuffer(),m.getVertexBuffer('position'),...m.subMeshes]);
       const pose=()=>[...rig.parts.values(),...rig.sockets.values()].flatMap(n=>Array.from(n.computeWorldMatrix(true).m));
       function frame(label){
          const active=root.getChildMeshes().filter(m=>m.isEnabled());
          const triangles=active.reduce((n,m)=>n+m.getTotalIndices()/3,0);
          const ranges=active.reduce((n,m)=>n+m.subMeshes.length,0);
          const bytes=active.reduce((n,m)=>n+m.getVerticesDataKinds().reduce((a,k)=>a+m.getVertexBuffer(k).byteStride*m.getTotalVertices(),0)+m.getTotalIndices()*(m.geometry.getIndexBuffer().is32Bits?4:2),0);
          check(root.getChildMeshes().length===resident.length,'New meshes');
          for(const [m,g,idx,v,...subs] of resident){
            check(!m.isDisposed()&&m.geometry===g&&g.getIndexBuffer()===idx&&m.getVertexBuffer('position')===v&&m.subMeshes.length===subs.length&&subs.every((s,i)=>m.subMeshes[i]===s),'Rebuilt visual');
          }
          globalThis.rcFrames[label]={level:rig.lod?.level??0,pixels:rig.lod?.pixels,triangles,ranges,bytes,
            meshes:active.length,babylon:engine._drawCalls.current,webgl:globalThis.rcDraw,sceneTriangles:globalThis.rcTris};
          globalThis.rcPoses[label]=pose();
       }
       function startDraw(){engine._drawCalls.fetchNewFrame();globalThis.rcDraw=0;globalThis.rcTris=0;}
      `,
          );
          code = replace(
            code,
            'renderer.render(true);',
            `startDraw();renderer.render(true);frame(name);`,
          );
          return replace(
            code,
            'poses[name] = bones.flatMap',
            `
       if(name==='impact'||name==='hit'){
        for(const [tag,h] of [['mid',16],['far',30],['midBack',16],['nearBack',10]]){
          renderer.setViewHeight(h);
          scene.render();
          await scene.whenReadyAsync();
          startDraw();scene.render();
          frame(name+'-'+tag);
          images[name+'-'+tag]=png();
        }
       }
       poses[name] = bones.flatMap`,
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
const save = (file, x) => writeFileSync(join(output, file), JSON.stringify(x, null, 2) + '\n');
async function capture(name, item, lod) {
  const dir = name + (lod ? '-lod' : '-control');
  mkdirSync(join(output, dir));
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  try {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<canvas></canvas>');
    await page.evaluate(() => {
      globalThis.rcFrames = {};
      globalThis.rcPoses = {};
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
              if (args[0] === this.TRIANGLES)
                globalThis.rcTris +=
                  ((method.includes('Elements') ? args[1] : args[2]) / 3) *
                  (method.endsWith('Instanced') ? args.at(-1) : 1);
              return fn.apply(this, args);
            };
        }
    });
    await page.addScriptTag({ content: bundle.output[0].code });
    const result = await page.evaluate(
      async ({ recipe, lod }) => {
        globalThis.rcLod = lod;
        const r = await window.reviewBoss(recipe);
        return {
          ...r,
          frames: globalThis.rcFrames,
          build: globalThis.rcBuild,
          poses: globalThis.rcPoses,
        };
      },
      { recipe: item.recipe, lod },
    );
    assert.deepEqual(errors, []);
    const { images, ...rest } = result;
    save(dir + '/report.json', rest);
    for (const [key, data] of Object.entries(images))
      writeFileSync(join(output, dir, key + '.png'), Buffer.from(data, 'base64'));
    return result;
  } finally {
    await page.close();
  }
}
function diff(before, after, mask) {
  const a = decodePng(Buffer.from(before, 'base64')),
    b = decodePng(Buffer.from(after, 'base64'));
  assert.deepEqual([a.width, a.height, a.channels], [b.width, b.height, b.channels]);
  let changed = 0,
    sum = 0,
    max = 0,
    union = 0,
    intersection = 0;
  const foreground = (p, i) =>
    Math.abs(p[i] - p[0]) + Math.abs(p[i + 1] - p[1]) + Math.abs(p[i + 2] - p[2]) > 6;
  for (let i = 0; i < a.pixels.length; i += a.channels) {
    const x = foreground(a.pixels, i),
      y = foreground(b.pixels, i);
    if (x || y) union++;
    if (x && y) intersection++;
    let peak = 0;
    for (let c = 0; c < a.channels; c++) {
      const d = Math.abs(a.pixels[i + c] - b.pixels[i + c]);
      if (c < 3) sum += d;
      peak = Math.max(peak, d);
    }
    if (peak) changed++;
    max = Math.max(max, peak);
  }
  return {
    changed,
    max,
    ...(mask ? { union, iou: intersection / union, mean: sum / (3 * union) } : {}),
  };
}
const rows = [];
try {
  for (const name of names.length ? names : Object.keys(cases)) {
    const item = cases[name],
      a = await capture(name, item, false),
      b = await capture(name, item, true);
    const differences = {};
    for (const [key, data] of Object.entries(a.images))
      differences[key] = diff(data, b.images[key], /-(135|72)$/.test(key));
    const row = {
      name,
      sha256: item.sha256,
      control: a.frames,
      lod: b.frames,
      triangles: b.build.report.triangles,
      footprint: [a.build.footprint, b.build.footprint],
      buildMs: [a.build.ms, b.build.ms],
      differences,
    };
    rows.push(row);
    save('summary.json', { browser: browser.version(), backend: 'SwiftShader', rows });
    console.log(name, row.triangles, b.frames.impact, b.frames['impact-far'], differences['front-72']);
    assert.deepEqual(b.preview, a.preview);
    assert.deepEqual(b.combat, a.combat);
    assert.deepEqual(b.poses, a.poses);
    for (const key of ['impact', 'hit']) {
      for (const suffix of ['mid', 'far', 'midBack', 'nearBack'])
        assert.deepEqual(b.poses[key + '-' + suffix], b.poses[key]);
      for (const arm of [a, b]) {
        assert.equal(diff(arm.images[key], arm.images[key + '-nearBack'], false).changed, 0);
        assert.equal(diff(arm.images[key + '-mid'], arm.images[key + '-midBack'], false).changed, 0);
      }
    }
    assert.equal(Object.keys(b.preview.motion).length, item.recipe.clips.length);
    assert.equal(Object.keys(b.images).length, 22 + item.recipe.clips.length);
    for (const [key, frame] of Object.entries(b.frames)) {
      const expected = key.endsWith('-far') ? 2 : key.includes('-mid') ? 1 : 0;
      assert.equal(frame.level, expected, key);
      assert.equal(frame.triangles, row.triangles[expected]);
      for (const m of [frame, a.frames[key]]) assert(m.babylon === m.webgl && m.webgl > 0, key);
      assert.equal(frame.meshes, a.frames[key].meshes);
      assert.equal(frame.ranges, a.frames[key].ranges);
      assert.equal(frame.webgl, a.frames[key].webgl);
      assert(frame.sceneTriangles <= a.frames[key].sceneTriangles);
    }
    for (const [key, d] of Object.entries(differences)) {
      if ('iou' in d) assert(d.union > 100 && d.iou >= 0.98 && d.mean <= 8, key);
      else if (!b.frames[key]?.level) assert.equal(d.changed, 0, key);
    }
  }
} finally {
  await browser.close();
}
