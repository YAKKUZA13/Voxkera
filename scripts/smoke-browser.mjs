import { studioLocator } from './studio-test-navigation.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { root } from './lib.mjs';
import gate from './png-visual-gate.cjs';
const output=path.join(root,'artifacts/browser');fs.mkdirSync(output,{recursive:true});
const server=await preview({root:path.join(root,'examples/character'),configFile:false,logLevel:'silent',preview:{host:'127.0.0.1',port:0,strictPort:true,open:false}});
let browser,page;
const errors=[];
try {
  const installedChrome='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath=process.env.TOWER_CHROME||(process.platform==='win32'&&fs.existsSync(installedChrome)?installedChrome:undefined);
  browser=await chromium.launch({headless:true,executablePath,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const control = selector => studioLocator(page, selector);
  page=await browser.newPage({viewport:{width:1600,height:900}});
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error'||(/GPUValidationError|Invalid ShaderModule|Invalid RenderPipeline/i.test(message.text())))errors.push(message.text());});
  page.on('requestfailed',request=>errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  page.on('response',response=>{if(response.status()>=400)errors.push(`${response.status()} ${response.url()}`);});
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?workspace=character`,{waitUntil:'networkidle'});
  assert.equal(await page.evaluate(()=>typeof window.__voxkeraReview),'undefined','Capture operations require their explicit opt-in route');
  const ready=async id=>page.waitForFunction(id=>document.body.dataset.characterReady===id&&window.__voxkeraDiagnostics?.().ready&&window.__voxkeraDiagnostics().frames>10,id,{timeout:60_000});
  await ready('warden');
  const counts=await page.evaluate(()=>window.__voxkeraDiagnostics());
  const screenshots={};
  async function capture(name){
    const canvas=control('canvas'),bounds=await canvas.boundingBox(),png=await canvas.screenshot();
    fs.writeFileSync(path.join(output,`${name}.png`),png);screenshots[name]=gate.visualGate(png,bounds);
  }
  await capture('warden');
  const fixture=fs.readFileSync(path.join(root,'tests/fixtures/warden.json'),'utf8');
  const invalid=JSON.parse(fixture);invalid.parts[0].shapes[0].kind='unknown';
  await control('#character-json').fill(JSON.stringify(invalid));await control('#character-build').click();
  assert.ok((await control('#character-errors').textContent()).length>0);
  assert.equal((await page.evaluate(()=>window.__voxkeraDiagnostics())).meshes,counts.meshes,'Invalid recipe preserves good preview');
  for(let repeat=0;repeat<3;repeat++) {
    await page.evaluate(()=>window.__voxkeraRemount());await ready('warden');
    const after=await page.evaluate(()=>window.__voxkeraDiagnostics());
    for(const key of ['meshes','nodes','materials','geometries'])assert.equal(after[key],counts[key],`${key} leaks on remount`);
  }
  await control('#character-play').uncheck();
  await control('#character-part').selectOption({index:0});
  await page.evaluate(()=>{document.querySelector('#character-part').value='';});
  const box=await control('canvas').boundingBox();await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await page.waitForFunction(()=>document.querySelector('#character-part').value.length>0,{timeout:5000});
  await control('#character-socket').selectOption('weapon');if(!await control('#attachment-test-label').evaluate(e=>e.hidden))await control('#attachment-test').check(); await control('#character-equip').click();
  await page.waitForFunction(()=>document.body.dataset.equipmentReady==='rune-sword');await capture('attachment');
  for(const id of ['lantern-beetle','rune-sword']) {await control('#character-fixture').selectOption(id);await ready(id);await capture(id);}
  // Ordinary-chat flow: download context, import response, export feedback and valid data.
  await page.locator('[data-open-tool=source]').click();await page.locator('[data-open-page=source-chat]').click();
  await control('#character-brief').fill('Медная сова с подвижными крыльями');
  async function downloaded(click, filename) {
    const event=page.waitForEvent('download'); await click(); const download=await event;
    const file=path.join(output,filename); await download.saveAs(file); return fs.readFileSync(file,'utf8');
  }
  const prompt=await downloaded(()=>control('#character-prompt').click(),'chat-prompt.md');
  assert.ok(prompt.includes('Медная сова с подвижными крыльями')&&prompt.includes('Structural JSON Schema'));
  const owlFile=path.join(root,'examples/character/public/characters/copper-owl.json');
  const owl=fs.readFileSync(owlFile,'utf8');
  await control('#character-import').setInputFiles(owlFile);await ready('copper-owl');
  const owlCounts=await page.evaluate(()=>window.__voxkeraDiagnostics());
  const badOwl=JSON.parse(owl);badOwl.clips[0].tracks[0].part='missing';
  await control('#character-json').fill(JSON.stringify(badOwl));await control('#character-build').click();
  assert.match(await control('#character-errors').textContent(),/\/clips\/0\/tracks\/0\/part \[UnknownPart\]/);
  const feedback=await downloaded(()=>control('#character-feedback').click(),'chat-feedback.md');
  assert.ok(feedback.includes('UnknownPart')&&feedback.includes('/clips/0/tracks/0/part'));
  for(const key of ['meshes','nodes','materials','geometries'])assert.equal((await page.evaluate(()=>window.__voxkeraDiagnostics()))[key],owlCounts[key],`${key}: rejected chat response allocated resources`);
  await control('#character-json').fill('```json\n'+owl+'\n```');await control('#character-build').click();await ready('copper-owl');
  const exported=await downloaded(()=>control('#character-export').click(),'copper-owl-export.json');
  assert.deepEqual(JSON.parse(exported),JSON.parse(owl),'Export is validated current input, without Markdown fences');
  await control('#character-play').uncheck();
  async function painted(){const frame=await page.evaluate(()=>window.__voxkeraDiagnostics().frames);await page.waitForFunction(frame=>window.__voxkeraDiagnostics().frames>frame+2,frame);}
  await control('#character-clip').selectOption('');
  for(const view of ['front','side','back','three-quarter']) {
    await control('#character-view').selectOption(view);await painted();await capture(`copper-owl-${view}`);
  }
  await control('#character-clip').selectOption('flap');
  await control('#character-time').evaluate(input=>{input.value='0.5';input.dispatchEvent(new Event('input',{bubbles:true}));});
  await painted();await capture('copper-owl-flap');
  await control('#character-socket').selectOption('head-top');if(!await control('#attachment-test-label').evaluate(e=>e.hidden))await control('#attachment-test').check(); await control('#character-equip').click();
  await page.waitForFunction(()=>document.body.dataset.equipmentReady==='rune-sword');
  await control('#character-clip').selectOption('scan');
  await control('#character-time').evaluate(input=>{input.value='1';input.dispatchEvent(new Event('input',{bubbles:true}));});
  await painted();await capture('copper-owl-attachment');
  // Resolve an older fixture request after a newer hand-authored response was built.
  let releaseFixture,fixtureRequested;
  const held=new Promise(resolve=>{releaseFixture=resolve;}),requested=new Promise(resolve=>{fixtureRequested=resolve;});
  const fixtureRoute=async route=>{fixtureRequested();await held;await route.fulfill({contentType:'application/json',body:fs.readFileSync(path.join(root,'tests/fixtures/lantern-beetle.json'),'utf8')});};
  await page.route('**/characters/lantern-beetle.json',fixtureRoute);
  try {
    await control('#character-fixture').selectOption('lantern-beetle');await requested;
    await control('#character-json').fill(owl);await control('#character-build').click();await ready('copper-owl');
    const response=page.waitForResponse('**/characters/lantern-beetle.json');releaseFixture();await (await response).finished();
    await page.waitForLoadState('networkidle');
    assert.equal(await control('#character-json').inputValue(),owl,'Late fixture must not overwrite a newer edit');
    await ready('copper-owl');
  } finally {releaseFixture();await page.unroute('**/characters/lantern-beetle.json',fixtureRoute);}
  for(const key of ['meshes','nodes','materials','geometries'])assert.equal((await page.evaluate(()=>window.__voxkeraDiagnostics()))[key],owlCounts[key],`${key}: chat round trip leaked`);
  await control('#character-fixture').selectOption('rune-sword');await ready('rune-sword');
  await page.setViewportSize({width:900,height:600});await ready('rune-sword');await capture('resized');
  await control('#character-fixture').selectOption('warden');await ready('warden');
  await control('#character-resolution').selectOption('0');await capture('native-resolution');
  await page.evaluate(()=>window.__voxkeraDispose());
  assert.deepEqual(errors,[],'Console/network/runtime errors');
  const result={ok:true,testedWorkspace:root,source:'production Vite bundle; public dist APIs',backend:'webgl/swiftshader',counts,screenshots,chatWorkflow:{promptDownload:true,fileImport:true,fencedResponse:true,semanticFeedback:true,validatedExport:true,lateFixturePreservesEdit:true,newAssetViews:4,motionAndAttachment:true,independentAuthor:false}};
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(result,null,2)+'\n');
  for(const stale of ['failure.png','errors.json'])fs.rmSync(path.join(output,stale),{force:true});
  console.log(JSON.stringify(result,null,2));
} catch(error) {
  if(page)await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  fs.writeFileSync(path.join(output,'errors.json'),JSON.stringify({error:String(error),errors},null,2));throw error;
} finally {await browser?.close();await new Promise(resolve=>server.httpServer.close(resolve));}
