import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { root, npm, run, removeOwned } from './lib.mjs';
import { pack } from './pack.mjs';
const {output,manifest}=pack();
const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'voxkera-consumer-'));
let ok=false;
try {
  fs.writeFileSync(path.join(sandbox,'package.json'),JSON.stringify({name:'isolated-voxkera-consumer',private:true,type:'module'}));
  npm(['install','--ignore-scripts','--no-audit','--no-fund','--save-exact',...manifest.packages.map(p=>path.join(output,p.filename)),'@babylonjs/core@7.54.3','typescript@6.0.3','typescript-legacy@npm:typescript@5.7.3','vite@5.4.20'],sandbox);
  for(const p of manifest.packages)assert.ok(!fs.lstatSync(path.join(sandbox,'node_modules',p.name)).isSymbolicLink(),'Consumer must not use workspace links');
  fs.copyFileSync(path.join(root,'tests/pack-runtime.mjs'),path.join(sandbox,'runtime.mjs'));
  fs.copyFileSync(path.join(root,'tests/pack-types.mts'),path.join(sandbox,'types.mts'));
  fs.copyFileSync(path.join(root,'tests/pack-pure-types.mts'),path.join(sandbox,'pure-types.mts'));
  process.stdout.write(run(['runtime.mjs'],sandbox));
  fs.mkdirSync(path.join(sandbox,'scripts/ai-native'),{recursive:true});
  fs.copyFileSync(path.join(root,'scripts/ai-native/cli.mjs'),path.join(sandbox,'scripts/ai-native/cli.mjs'));
  fs.copyFileSync(path.join(root,'tests/pack-cli.mjs'),path.join(sandbox,'cli-test.mjs'));
  fs.copyFileSync(path.join(root,'tests/fixtures/warden.json'),path.join(sandbox,'warden.json'));
  process.stdout.write(run(['cli-test.mjs'],sandbox));
  const typeChecks=[
    {compiler:'typescript',mode:'NodeNext',skip:false,file:'pure-types.mts'},
    {compiler:'typescript',mode:'Bundler',skip:true,file:'types.mts'},
    {compiler:'typescript-legacy',mode:'Bundler',skip:false,file:'types.mts'},
  ];
  for(const {compiler,mode,skip,file} of typeChecks) {
    process.stdout.write(run([path.join(sandbox,`node_modules/${compiler}/bin/tsc`),'--noEmit','--strict','--skipLibCheck',String(skip),'--module',mode==='NodeNext'?'NodeNext':'ESNext','--moduleResolution',mode,'--target','ES2022','--lib','ES2022,DOM,DOM.Iterable',file],sandbox));
    console.log(`PASS packed declarations: ${compiler}, ${mode}, skipLibCheck=${skip}, ${file}`);
  }
  fs.writeFileSync(path.join(sandbox,'index.html'),'<html><body><script type="module" src="/entry.js"></script></body></html>');
  fs.writeFileSync(path.join(sandbox,'entry.js'),`import {buildSceneKit} from '@voxkera/scene-babylon';import {createCharacterAssetTemplate} from '@voxkera/voxel-babylon';import {compileCharacterAsset} from '@voxkera/voxel-core';import {loadCharacterRecipe} from '@voxkera/engine-recipe';import {findNavigationPath} from '@voxkera/engine-terrain';import {validateSceneKit} from '@voxkera/engine-scene';console.log(buildSceneKit,createCharacterAssetTemplate,compileCharacterAsset,loadCharacterRecipe,findNavigationPath,validateSceneKit);`);
  process.stdout.write(run([path.join(sandbox,'node_modules/vite/bin/vite.js'),'build'],sandbox));
  ok=true;
  fs.writeFileSync(path.join(root,'artifacts/pack-smoke.json'),JSON.stringify({ok,packages:manifest.packages.map(p=>({name:p.name,integrity:p.integrity})),runtime:'Node ESM .mjs, no tsx',typeChecks,browserBundle:true,testedWorkspace:root,babylonTypesLimit:'Babylon 7.54.3 declarations require Bundler resolution; TypeScript 6 DOM WebGPU declarations also require skipLibCheck. Pure packages are tested with strict NodeNext and full declaration checking.'},null,2)+'\n');
  console.log('PASS isolated npm tarballs: JavaScript runtime, all six public declarations, exports restrictions and browser bundle');
} finally {
  if(ok&&process.env.KEEP_ENGINE_CONSUMER!=='1')removeOwned(sandbox,os.tmpdir());
  else console.log(`Consumer retained for review: ${sandbox}`);
}
