import assert from 'node:assert/strict';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const sha = (x) => createHash('sha256').update(x).digest('hex');
function replace(code, from, to) {
  assert.equal(code.split(from).length, 2, 'Unexpected PathOfBydlo source anchor ' + from);
  return code.replace(from, to);
}
function library(code) {
  code = replace(
    code,
    'const compiled = compileCharacterAsset(recipeJson);',
    `
    const start = performance.now();
    const compiled = compileCharacterAsset(recipeJson);`,
  );
  code = replace(
    code,
    'const template = createCharacterAssetTemplate(this.scene, compiled.asset, {',
    `
    const ready = performance.now();
    function compile(scene,asset,options) {
      if(!window.rcCandidate) return createCharacterAssetTemplate(scene,asset,options);
      return createRigidCharacterTemplate(scene,asset,[],{...options,compactMaterials:true}).template;
    }
    const template = compile(this.scene, compiled.asset, {`,
  );
  code = replace(
    code,
    'const handle: CharacterTemplateHandle = {',
    `
    window.rcModels.push({id,compileMs:ready-start,templateMs:performance.now()-ready,
      meshes:template.geometryCount, ...getCharacterTemplateFootprint(template)});
    const handle: CharacterTemplateHandle = {`,
  );
  return (
    "import {createRigidCharacterTemplate,getCharacterTemplateFootprint} from '@voxkera/voxel-babylon';\n" +
    code
  );
}
function stage(code) {
  // Extract the original scripted input, so the deterministic replay never
  // has a second, independently maintained copy of the command schedule.
  code = replace(
    code,
    'const props = new PrefabMeshCache();',
    'const props = new PrefabMeshCache(), propBuffers=[];',
  );
  code = replace(
    code,
    "mesh.thinInstanceSetBuffer('matrix', world, 16, true);",
    `
    mesh.thinInstanceSetBuffer('matrix', world, 16, true);
    if(query.has('proof'))propBuffers.push([mesh.getVertexBuffer('world0').getWrapperBuffer(),world.byteLength]);`,
  );
  const input = code.slice(
    code.indexOf('if (tick % 120'),
    code.indexOf('const stepAt = performance.now();'),
  );
  assert(input.includes("kind: 'action-start'"));
  code = replace(
    code,
    'renderer.engine.runRenderLoop(() => {',
    `
    if(query.has('proof')){
      renderer.engine.getDeltaTime=()=>1000/SIM_HZ;
      const samples=[], trace=[], images={};
      for(let i=0;i<=60;i++){
        const tick=simulation.currentTick;
        ${input}
        const frame=simulation.step({checksum:false});
        trace.push([tick,hashData(frame.snapshot),hashData(frame.events)]);
        present(frame,tick,false);
        if(![0,20,60].includes(tick))continue;
        renderer.pushSnapshot(frame.snapshot);
        renderer.render();
        await renderer.scene.whenReadyAsync();
        gl.reset();
        renderer.render(true);
        const sample=gl.read();
        samples.push({tick,...sample,triangles:sample.submittedIndices/3,
          babylon:sceneCounters.drawCallsCounter.current,stats:renderer.stats(),
          packed:renderer.stageIvPackedBatches(),heap:performance.memory?.usedJSHeapSize});
        images[tick]=canvas.toDataURL().split(',')[1];
      }
      const hardware=renderer.engine.getGlInfo();
      const size=[renderer.engine.getRenderWidth(),renderer.engine.getRenderHeight()];
      sceneCounters.dispose();props.dispose();renderer.dispose();simulation.dispose();
      state.result={trace,samples,images,hardware,size,config,seed,dungeonHash:dungeon.dungeonRevisionHash,
        remainingPropBytes:propBuffers.reduce((n,[b,size])=>n+(b.getBuffer()?size:0),0),
        cleanup:{meshes:renderer.scene.meshes.length,materials:renderer.scene.materials.length,
          nodes:renderer.scene.transformNodes.length,geometries:renderer.scene.geometries.length,
          liveInstances:renderer.stats().characterLiveInstances,glBytes:gl.read().residentBytes}};
    } else renderer.engine.runRenderLoop(() => {`,
  );
  return replace(
    code,
    '    simulatedTicks,\n    simulationTick,',
    `    rawFrames: frames,rawCpu:cpu,rawGpu:gpu,
    simulatedTicks,
    simulationTick,`,
  );
}
function combat(code) {
  code = replace(code, 'const preview = await studio(recipe, images);', 'const preview = null;');
  code = replace(code, "    quality: 'low',", "    quality: 'low',diagnostics:true,");
  code = replace(
    code,
    'const renderer = GameRenderer.create({',
    `
  const start=performance.now();
  const renderer = GameRenderer.create({`,
  );
  code = replace(
    code,
    'const { scene, engine } = renderer;',
    `
  const {scene,engine}=renderer;
  const hardware=engine.getGlInfo(),size=[engine.getRenderWidth(),engine.getRenderHeight()];
  const frames=[],trace=[],samples=[],gl=window.__instanceGl;
  let firstMs,last;`,
  );
  code = replace(
    code,
    '    const bones = root.getChildTransformNodes();',
    `
    firstMs=performance.now()-start;
    const bones = root.getChildTransformNodes();`,
  );
  code = replace(
    code,
    '      if (tick % 4 === 0 || name) renderer.render();',
    `
      if(gl)trace.push([tick,hashData(snapshot),hashData(events)]);
      if(!gl){
        await new Promise(r=>requestAnimationFrame(r));
        const now=performance.now();
        engine.beginFrame();
        renderer.render();
        engine.endFrame();
        const st=renderer.stats();
        frames.push({tick,dt:last===undefined?null:now-last,cpu:st.renderCpuMs,gpu:st.gpuFrameMs,
          heap:performance.memory?.usedJSHeapSize});
        last=now;
        if(!name)continue;
      } else if(tick % 4 === 0 || name) renderer.render();`,
  );
  code = replace(
    code,
    '      if (!name) continue;\n      await scene.whenReadyAsync();',
    '      if (!name) continue;\n      if(gl)await scene.whenReadyAsync();',
  );
  code = replace(
    code,
    '      renderer.render(true);',
    `
      if(gl){gl.reset();engine._drawCalls.fetchNewFrame();renderer.render(true);
        const sample=gl.read();
        samples.push({tick,...sample,triangles:sample.submittedIndices/3,babylon:engine._drawCalls.current,
          heap:performance.memory?.usedJSHeapSize});
      }`,
  );
  code = replace(
    code,
    '      images[name] = png();\n      poses[name]',
    '      if(gl) images[name] = png();\n      poses[name]',
  );
  code = replace(
    code,
    '    poseDelta,\n    damage,',
    `    poseDelta,poses,hardware,size,frames,trace,samples,firstMs,
    glBytes:gl?.read().residentBytes,geometries:scene.geometries.length,
    damage,`,
  );
  return "import {hashData} from '@arpg/game-domain';\n" + code;
}
export async function buildGame(game, boss) {
  const { build } = await import(
    pathToFileURL(join(game, 'node_modules/vite/dist/node/index.js')).href
  );
  const app = join(game, 'apps/web');
  const seen = {};
  const built = await build({
    root: app,
    configFile: join(app, 'vite.config.ts'),
    logLevel: 'error',
    resolve: {
      alias: [
        {
          find: /^@voxkera\/voxel-babylon$/,
          replacement: resolve('packages/voxel-babylon/dist/index.js'),
        },
      ],
    },
    plugins: [
      {
        name: 'rc06-pair',
        enforce: 'pre',
        transform(code, id) {
          const fn = id.endsWith('/presentation/characters.ts')
            ? library
            : id.endsWith('/apps/web/src/scalability.ts')
              ? stage
              : id.endsWith('/tests/e2e/boss-review/main.ts')
                ? combat
                : null;
          if (fn) {
            seen[fn.name] = sha(code);
            return fn(code);
          }
        },
      },
    ],
    build: {
      target: 'es2022',
      write: false,
      copyPublicDir: false,
      rollupOptions: {
        input: boss ? join(game, 'tests/e2e/boss-review/main.ts') : join(app, 'scalability.html'),
      },
    },
  });
  assert(seen.library && seen[boss ? 'combat' : 'stage']);
  const files = {};
  for (const f of built.output) files['/' + f.fileName] = f.code ?? f.source;
  if (boss)
    files['/scalability.html'] =
      '<canvas></canvas><script type="module" src="/' +
      built.output.find((f) => f.isEntry).fileName +
      '"></script>';
  const manifest = {
    seen,
    files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, sha(v)])),
    lock: sha(readFileSync(join(game, 'package-lock.json'))),
  };
  return { files, manifest };
}
