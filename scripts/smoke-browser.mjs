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
  page=await browser.newPage({viewport:{width:1600,height:900}});
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',message=>{if(message.type()==='error'||(/GPUValidationError|Invalid ShaderModule|Invalid RenderPipeline/i.test(message.text())))errors.push(message.text());});
  page.on('requestfailed',request=>errors.push(`${request.url()}: ${request.failure()?.errorText}`));
  page.on('response',response=>{if(response.status()>=400)errors.push(`${response.status()} ${response.url()}`);});
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`,{waitUntil:'networkidle'});
  const ready=async id=>page.waitForFunction(id=>document.body.dataset.characterReady===id&&window.__voxkeraDiagnostics?.().ready&&window.__voxkeraDiagnostics().frames>10,id,{timeout:60_000});
  await ready('warden');
  const counts=await page.evaluate(()=>window.__voxkeraDiagnostics());
  const screenshots={};
  async function capture(name){
    const canvas=page.locator('canvas'),bounds=await canvas.boundingBox(),png=await canvas.screenshot();
    fs.writeFileSync(path.join(output,`${name}.png`),png);screenshots[name]=gate.visualGate(png,bounds);
  }
  await capture('warden');
  const fixture=fs.readFileSync(path.join(root,'tests/fixtures/warden.json'),'utf8');
  const invalid=JSON.parse(fixture);invalid.parts[0].shapes[0].kind='unknown';
  await page.locator('#character-json').fill(JSON.stringify(invalid));await page.locator('#character-build').click();
  assert.ok((await page.locator('#character-errors').textContent()).length>0);
  assert.equal((await page.evaluate(()=>window.__voxkeraDiagnostics())).meshes,counts.meshes,'Invalid recipe preserves good preview');
  for(let repeat=0;repeat<3;repeat++) {
    await page.evaluate(()=>window.__voxkeraRemount());await ready('warden');
    const after=await page.evaluate(()=>window.__voxkeraDiagnostics());
    for(const key of ['meshes','nodes','materials','geometries'])assert.equal(after[key],counts[key],`${key} leaks on remount`);
  }
  await page.locator('#character-play').uncheck();
  await page.locator('#character-part').selectOption({index:0});
  await page.evaluate(()=>{document.querySelector('#character-part').value='';});
  const box=await page.locator('canvas').boundingBox();await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
  await page.waitForFunction(()=>document.querySelector('#character-part').value.length>0,{timeout:5000});
  await page.locator('#character-socket').selectOption('weapon');await page.locator('#character-equip').click();
  await page.waitForFunction(()=>document.body.dataset.equipmentReady==='rune-sword');await capture('attachment');
  for(const id of ['lantern-beetle','rune-sword']) {await page.locator('#character-fixture').selectOption(id);await ready(id);await capture(id);}
  await page.setViewportSize({width:900,height:600});await ready('rune-sword');await capture('resized');
  await page.locator('#character-fixture').selectOption('warden');await ready('warden');
  await page.locator('#character-resolution').selectOption('0');await capture('native-resolution');
  await page.evaluate(()=>window.__voxkeraDispose());
  assert.deepEqual(errors,[],'Console/network/runtime errors');
  const result={ok:true,testedWorkspace:root,source:'production Vite bundle; public dist APIs',backend:'webgl/swiftshader',counts,screenshots};
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(result,null,2)+'\n');
  for(const stale of ['failure.png','errors.json'])fs.rmSync(path.join(output,stale),{force:true});
  console.log(JSON.stringify(result,null,2));
} catch(error) {
  if(page)await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  fs.writeFileSync(path.join(output,'errors.json'),JSON.stringify({error:String(error),errors},null,2));throw error;
} finally {await browser?.close();await new Promise(resolve=>server.httpServer.close(resolve));}
