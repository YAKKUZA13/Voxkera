import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { root, npm, run, removeOwned } from './lib.mjs';
import { pack } from './pack.mjs';
import { studioLocator } from './studio-test-navigation.mjs';
import gate from './png-visual-gate.cjs';
const output = path.join(root, 'artifacts/ai-native/game-consumer'); fs.mkdirSync(output, { recursive: true });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const expected = fs.readFileSync(path.join(root, 'docs/ai-native/evidence/studio-export-owl.json'));
assert.equal(sha(expected), sha(fs.readFileSync(path.join(root, 'examples/asset-game/public/assets/studio-owl.json'))));
let gameRoot = path.join(root, 'examples/asset-game'), sandbox, packages = [], ok = false;
if (process.env.GAME_WORKSPACE !== '1') {
  const packed = pack(); packages = packed.manifest.packages.map(p => ({ name: p.name, integrity: p.integrity }));
  sandbox = fs.mkdtempSync(path.join(output, 'packed-')); gameRoot = sandbox;
  fs.cpSync(path.join(root, 'examples/asset-game'), sandbox, { recursive: true, filter: source => !['dist','node_modules'].includes(path.basename(source)) });
  npm(['install','--ignore-scripts','--no-audit','--no-fund',...packed.manifest.packages.map(p=>path.join(packed.output,p.filename)),'vite@5.4.20','typescript@6.0.3','@babylonjs/core@7.54.3'],sandbox);
  for (const p of packages) assert.ok(!fs.lstatSync(path.join(sandbox,'node_modules',p.name)).isSymbolicLink());
  run([path.join(sandbox,'node_modules/typescript/bin/tsc'),'--noEmit'],sandbox);
  run([path.join(sandbox,'node_modules/vite/bin/vite.js'),'build'],sandbox);
}
const appServer = await preview({ root: gameRoot, configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
const studioServer = await preview({ root: path.join(root, 'examples/character'), configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
const gameOrigin = `http://127.0.0.1:${appServer.httpServer.address().port}`, studioOrigin = `http://127.0.0.1:${studioServer.httpServer.address().port}`;
let browser, page; const errors = [], external = [], anchorErrors = [], captures = [];
try {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  browser = await chromium.launch({ headless: true, executablePath: process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined), args: ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width:1280,height:800 }, recordVideo: {dir:path.join(output,'video'),size:{width:1280,height:800}} });
  page = await context.newPage(); page.setDefaultTimeout(12000);
  const observe = page => { page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'||/GPUValidationError|Invalid ShaderModule|Invalid RenderPipeline/.test(m.text()))errors.push(m.text());});page.on('requestfailed',r=>errors.push(`${r.url()}: ${r.failure()?.errorText}`));page.on('request',r=>{if(/^https?:/.test(r.url())&&!r.url().startsWith(gameOrigin+'/')&&!r.url().startsWith(studioOrigin+'/'))external.push(r.url());}); };
  observe(page);
  // Generate the playable content through the actual Studio edit/export UI in the same recording.
  const c = selector => studioLocator(page,selector);
  await page.goto(studioOrigin+'/?studio-test=1',{waitUntil:'networkidle'}); await page.waitForFunction(()=>document.body.dataset.characterReady==='warden');
  await c('#character-fixture').selectOption('copper-owl');await page.waitForFunction(()=>document.body.dataset.characterReady==='copper-owl');
  await c('#character-part').selectOption('head');await c('#topology-new-id').fill('head-shell');await c('#topology-select-all').click();
  await page.locator('[data-part-page=split] details>summary').click();await c('#topology-points input[value="head-top"]').check();
  const revision=await page.evaluate(()=>Number(document.body.dataset.characterRevision));await c('#topology-split').click();await page.waitForFunction(n=>Number(document.body.dataset.characterRevision)>n,revision);
  const studioHash=await c('#editor-source-hash').inputValue();assert.equal(studioHash,sha(expected));
  const event=page.waitForEvent('download');await c('#character-export').click();const download=await event, exported=fs.readFileSync(await download.path());assert.deepEqual(exported,expected);
  fs.writeFileSync(path.join(output,'studio-export.json'),exported);await page.screenshot({path:path.join(output,'studio-to-game.png')});
  await page.goto(gameOrigin+'/?game-test=1',{waitUntil:'networkidle'});
  const ready = page => page.waitForFunction(hash=>document.body.dataset.gameReady===hash&&window.__relay?.state().ready,sha(expected));
  await ready(page);await page.locator('#asset-import').setInputFiles({name:'studio-export.json',mimeType:'application/json',buffer:exported});await ready(page);
  const state = () => page.evaluate(()=>window.__relay.state());
  assert.equal((await state()).instances,3);assert.equal((await state()).geometryShared,true);assert.equal((await state()).partCount,8);
  await page.screenshot({path:path.join(output,'game-start.png')});
  await page.locator('canvas').click({position:{x:20,y:20}});const beforeMove=await state();
  await page.keyboard.down('ArrowUp');await page.waitForTimeout(180);await page.keyboard.up('ArrowUp');assert.ok(Math.hypot((await state()).position.x-beforeMove.position.x,(await state()).position.z-beforeMove.position.z)>.05);assert.deepEqual((await state()).camera,beforeMove.camera,'Arrow input must not orbit the camera');
  const clickWorld = async (x,z) => {const p=await page.evaluate(({x,z})=>window.__relay.project(x,z),{x,z});assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.tagName,p),'CANVAS',JSON.stringify(p));await page.mouse.click(p.x,p.y);await page.waitForFunction(({x,z})=>{const p=window.__relay.state().position;return Math.hypot(p.x-x,p.z-z)<.15;},{x,z});};
  for(const [i,[x,z]]of [[-6,4],[0,5],[6,4]].entries()){
    await clickWorld(x,z);await page.keyboard.press('KeyE');await page.waitForFunction(i=>window.__relay.state().carrying===i,i);
    const s=await state();const error=Math.hypot(...s.point.map((v,j)=>v-s.anchor[j]));assert.ok(error<1e-6);anchorErrors.push(error);
    if(i===0){await page.screenshot({path:path.join(output,'game-carrying.png')});assert.notDeepEqual(s.playerHead,s.npcHead,'Instances advance animation independently');}
    await clickWorld(0,-5);await page.keyboard.press('KeyE');await page.waitForFunction(n=>window.__relay.state().delivered.length===n,i+1);
  }
  assert.equal((await state()).won,true);assert.equal(await page.locator('#finish').isVisible(),true);await page.screenshot({path:path.join(output,'game-complete.png')});
  const video=page.video();await page.close();await context.close();const videoPath=await video.path();fs.copyFileSync(videoPath,path.join(output,'studio-to-game.webm'));
  const converted=spawnSync(process.env.FFMPEG||'ffmpeg',['-y','-i',path.join(output,'studio-to-game.webm'),'-c:v','libx264','-preset','fast','-crf','22','-pix_fmt','yuv420p','-movflags','+faststart',path.join(output,'studio-to-game.mp4')],{windowsHide:true,stdio:'ignore',timeout:120000});
  // Negative inputs, lifecycle and small backing buffers use an unrecorded validation session.
  const checks=await browser.newContext({viewport:{width:1280,height:800}});page=await checks.newPage();page.setDefaultTimeout(12000);observe(page);
  await page.goto(gameOrigin+'/?game-test=1',{waitUntil:'networkidle'});await ready(page);
  const baseline=await page.evaluate(()=>window.__relay.state());
  for(let n=0;n<3;n++){await page.locator('#restart').click();await page.waitForTimeout(120);const s=await page.evaluate(()=>window.__relay.state());for(const key of ['meshes','nodes','materials','geometries'])assert.equal(s[key],baseline[key],`${key} leaks on restart`);}
  for(const [name,buffer]of [['invalid.json',Buffer.from('{}')],['unsupported.json',fs.readFileSync(path.join(root,'tests/fixtures/warden.json'))],['oversized.json',Buffer.alloc(1000001,32)]]){
    await page.locator('#asset-import').setInputFiles({name,mimeType:'application/json',buffer});await page.waitForFunction(()=>document.querySelector('#load-error').textContent.length>0);assert.equal(await page.locator('#asset-hash').textContent(),studioHash);const s=await page.evaluate(()=>window.__relay.state());for(const key of ['meshes','nodes','materials','geometries'])assert.equal(s[key],baseline[key]);
  }
  await page.evaluate(()=>{const original=File.prototype.arrayBuffer;window.__releaseRead=undefined;File.prototype.arrayBuffer=function(){if(this.name==='held.json')return new Promise(resolve=>{window.__releaseRead=()=>original.call(this).then(resolve);});return original.call(this);};});
  const modified=JSON.parse(exported);modified.palette[0].color=[.7,.1,.1];
  await page.locator('#asset-import').setInputFiles({name:'held.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(modified))});await page.waitForFunction(()=>Boolean(window.__releaseRead));
  await page.locator('#asset-import').setInputFiles({name:'newer.json',mimeType:'application/json',buffer:exported});await ready(page);await page.evaluate(()=>window.__releaseRead());await page.waitForTimeout(100);assert.equal(await page.locator('#asset-hash').textContent(),studioHash);
  for(const size of [64,128]){const data=await page.evaluate(size=>window.__relay.capture(size),size);const png=Buffer.from(data.split(',')[1],'base64');assert.equal(png.readUInt32BE(16),size);assert.equal(png.readUInt32BE(20),size);const nonblank=gate.visualGate(png,{width:size,height:size},{minColors:8,minForeground:50});fs.writeFileSync(path.join(output,`game-${size}.png`),png);captures.push({size,sha256:sha(png),nonblank});}
  await page.setViewportSize({width:390,height:844});await page.locator('#restart').click();await page.screenshot({path:path.join(output,'game-mobile.png')});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));const initialPosition=await page.evaluate(()=>window.__relay.state().position);const up=await page.locator('[data-move=up]').boundingBox();await page.mouse.move(up.x+up.width/2,up.y+up.height/2);await page.mouse.down();await page.waitForTimeout(180);await page.mouse.up();const moved=await page.evaluate(()=>window.__relay.state().position);assert.ok(Math.hypot(moved.x-initialPosition.x,moved.z-initialPosition.z)>.05);
  await page.evaluate(()=>window.__relay.dispose());
  await page.goto(gameOrigin+'/?game-test=1&runtime-model-pipeline=worker-2',{waitUntil:'networkidle'});await ready(page);
  const runtime = await page.evaluate(()=>window.__relay.cache().runtime);
  assert.equal(runtime.workersStarted,1);assert.equal(runtime.active+runtime.waiting+runtime.preparedBytes,0);
  assert.ok(runtime.peakPreparedBytes>0 && runtime.publication.steps>0);
  assert.equal((await state()).geometryShared,true);
  await page.evaluate(()=>window.__relay.dispose());assert.deepEqual(errors,[]);assert.deepEqual(external,[]);await checks.close();
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({ok:true,isolatedTarballs:Boolean(sandbox),packages,studioSourceHash:studioHash,consumerSourceHash:sha(fs.readFileSync(path.join(gameRoot,'public/assets/studio-owl.json'))),instances:3,sharedGeometry:true,deliveries:3,anchorErrors,captures,runtime,video:converted.status===0?'studio-to-game.mp4':'studio-to-game.webm',checks:['real Studio split/export/import into game','keyboard and pointer gameplay','public navigation around blockers','independent shared-template instances','chest attachment','win/restart lifecycle','invalid/unsupported/oversized input isolation','late file read cancellation','real 64/128 buffers','mobile movement','public packaged Worker and frame publication'],visualApproval:'not evaluated'},null,2)+'\n');
  ok=true;for(const stale of ['failure.png','failure-state.json'])fs.rmSync(path.join(output,stale),{force:true});console.log(`PASS playable consumer: Studio hash ${studioHash}, ${sandbox?'isolated public tarballs':'workspace build'}, 3 deliveries, independent instances, attachment, video, 64/128 captures, lifecycle/input guards; ${output}`);
}catch(e){if(page&&!page.isClosed()){await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});const debug=await page.evaluate(()=>window.__relay?.state()).catch(()=>null);fs.writeFileSync(path.join(output,'failure-state.json'),JSON.stringify({debug,errors,error:String(e)},null,2));}throw e;}
finally{await browser?.close();await new Promise(resolve=>appServer.httpServer.close(resolve));await new Promise(resolve=>studioServer.httpServer.close(resolve));if(ok&&sandbox&&process.env.KEEP_GAME_CONSUMER!=='1')removeOwned(sandbox,output);}
