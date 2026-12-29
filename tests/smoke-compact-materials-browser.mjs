// Standalone WebGL2 colour regression, independent of the local game archive.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { build } = createRequire(new URL('../packages/voxel-babylon/package.json', import.meta.url))(
  'esbuild',
);
const recipe = JSON.parse(readFileSync('tests/fixtures/warden.json', 'utf8'));
const source = `
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createVoxelStage, createRigidCharacterTemplate, createPackedCharacterBatch } from '@voxkera/voxel-babylon';
window.sample = async function(recipe, compactMaterials){
 const canvas=document.createElement('canvas');
 canvas.width=384;canvas.height=384;
 const engine=new Engine(canvas,false,{preserveDrawingBuffer:true});
 const scene=new Scene(engine);
 try {
   const camera=new ArcRotateCamera('camera',1.24,1.36,1.5,Vector3.Zero(),scene);
   new HemisphericLight('light',Vector3.Up(),scene);
   const result=compileCharacterAsset(recipe);
   const materials={all:{useEmissiveAsIllumination:false},palette:{
    steel:{emissive:[.15,.07,.2]},gold:{emissive:[.9,.2,.1],emissiveStrength:2},face:{emissive:[.2,.4,.3]}
   }};
   const {template,report}=createRigidCharacterTemplate(scene,result.asset,[],{materials,compactMaterials});
   const rig=template.instantiate();
   const frames={};
   async function snap(name){
     scene.render();
     await scene.whenReadyAsync();
     engine._drawCalls.fetchNewFrame();
     scene.render();
     frames[name]={calls:engine._drawCalls.current,image:canvas.toDataURL()};
   }
   await snap('rest');
   const hit={all:{tint:[1,.55,.55]}};
   rig.setMaterialOverrides(hit); await snap('hit');
   rig.setMaterialOverrides({palette:{gold:{tint:[0,1,.3]}}}); await snap('tint');
   rig.setMaterialOverrides({palette:{steel:{useEmissiveAsIllumination:true}}}); await snap('lighting');
   rig.setMaterialOverrides({palette:{face:{emissive:[.3,.8,.1]}}}); await snap('changed');
   rig.setMaterialOverrides({palette:{steel:{alpha:.35}}}); await snap('alpha');
   rig.clearMaterialOverrides();
   scene.texturesEnabled=false; await snap('disabled');
   scene.texturesEnabled=true; await snap('clear');
   rig.dispose();
   const shared=template.instantiateShared(); await snap('native');
   template.setMaterialOverrides({});await snap('native-reset');
   shared.dispose();
   template.setMaterialOverrides(materials);
   const batch=createPackedCharacterBatch(template,{capacity:2,highlight:hit});
   if(compactMaterials && !batch.meshes.some(m=>m.getVertexBuffer('uv')?.byteStride===2))throw Error('Packed UV format');
   const id=batch.spawn(0,0,0,0);batch.sync();await snap('packed');
   batch.setHighlighted(id,true);batch.sync();await snap('packed-hit');
   const stage=createVoxelStage(scene,camera,{viewHeight:1.5,glowIntensity:.45,pixelHeight:0,shadowMapSize:128});
   batch.meshes.forEach(mesh=>stage.addMesh(mesh));
   await snap('glow-hit');
   batch.setHighlighted(id,false);batch.sync();await snap('glow');
   stage.glow.isEnabled=false;await snap('no-glow');
   stage.dispose();
   const buffers=batch.meshes.map(m=>m.getVertexBuffer('world0').getWrapperBuffer());
   template.dispose();
   batch.dispose();
   if(buffers.some(b=>b.getBuffer()))throw Error('Packed matrix buffers still referenced');
   return {frames, report, textures:scene.textures.length, meshes:scene.meshes.length};
 } finally {scene.dispose();engine.dispose();}
};
`;
const built = await build({
  stdin: { contents: source, resolveDir: process.cwd() },
  write: false,
  bundle: true,
  format: 'esm',
  target: 'es2022',
});
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  await page.addScriptTag({ type: 'module', content: built.outputFiles[0].text });
  const sample = (compact) =>
    page.evaluate(({ recipe, compact }) => window.sample(recipe, compact), { recipe, compact });
  const a = await sample(false),
    b = await sample(true);
  assert.deepEqual(errors, []);
  assert.equal(b.meshes, 0);
  assert.equal(b.textures, a.textures);
  assert(b.report.materials.paletteBytes > 0);
  const draws = {};
  for (const [key, frame] of Object.entries(a.frames)) {
    const next = b.frames[key];
    assert(frame.calls > 0 && next.calls > 0);
    assert(frame.image === next.image, key + ' pixels');
    draws[key] = [frame.calls, next.calls];
    if (['tint', 'lighting', 'changed', 'alpha', 'disabled', 'native-reset'].includes(key))
      assert.equal(next.calls, frame.calls, key);
    else assert(next.calls < frame.calls, key);
  }
  for (const frame of ['hit', 'changed', 'lighting', 'tint', 'alpha'])
    assert(b.frames[frame].image !== b.frames.rest.image, frame);
  assert(b.frames.rest.image === b.frames.clear.image);
  assert(b.frames.glow.image !== b.frames['no-glow'].image);
  assert(b.frames.packed.image !== b.frames['packed-hit'].image);
  console.log(JSON.stringify({ browser: browser.version(), draws, metrics: b.report.materials }));
} finally {
  await browser.close();
}
