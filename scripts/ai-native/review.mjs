import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {preview} from 'vite';
import {chromium} from 'playwright';
import {root,walk} from '../lib.mjs';
import gate from '../png-visual-gate.cjs';
import {createReviewPlan,createShoulderPlan,REVIEW_LIMITS} from './review-plan.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=(code,message,exitCode=4)=>{throw Object.assign(new Error(message),{code,exitCode});};
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

/** One bounded browser job; original render command and its profile stay separate. */
export async function reviewRecipe(input,options,runtimeVersion){
 return capturePlan(input,options,runtimeVersion,createReviewPlan);
}

export async function reviewShoulder(input,options,runtimeVersion){
 return capturePlan(input,options,runtimeVersion,createShoulderPlan);
}

async function capturePlan(input,options,runtimeVersion,makePlan){
 if(!options.out||/^[a-z][a-z\d+.-]*:\/\//i.test(options.out))fail('InvalidOutput','Provide --out <local-directory>',2);
 if(['force','views','clip','time'].some(key=>Object.hasOwn(options,key)))fail('InvalidArguments','Review uses its fixed matrix and immutable outputs; use render for custom views/pose',2);
 const plan=makePlan(input.asset.recipe),dist=path.join(root,'examples/character/dist');
 if(!fs.existsSync(path.join(dist,'index.html')))fail('MissingPreviewBuild','Run npm run build before review',5);
 const bundleHash=hash(walk(dist).filter(file=>/\.(js|html)$/.test(file)).map(file=>path.relative(dist,file)+':'+hash(fs.readFileSync(file))).join('\n'));
 const sourceHash=hash(input.text),errors=[],captures=[];let browser,page,destination,totalBytes=0;
 const server=await preview({root:path.join(root,'examples/character'),configFile:false,logLevel:'silent',preview:{host:'127.0.0.1',port:0,strictPort:true,open:false}});
 const write=(name,bytes)=>{if(!/^[a-z0-9-]+\.(png|json|html)$/.test(name))fail('UnsafeOutput','Generated filename rejected',2);totalBytes+=Buffer.byteLength(bytes);if(totalBytes>REVIEW_LIMITS.outputBytes)fail('ReviewOutputBudget','Review output exceeds 64 MB');fs.writeFileSync(path.join(destination,name),bytes,{flag:'wx'});};
 try{
  const installed='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',executablePath=process.env.TOWER_CHROME||(process.platform==='win32'&&fs.existsSync(installed)?installed:undefined),args=['--use-angle=swiftshader','--enable-unsafe-swiftshader'];
  try{browser=await chromium.launch({headless:true,executablePath,args,timeout:15000});}catch{fail('BrowserUnavailable','Install Playwright Chromium or provide TOWER_CHROME',5);}
  page=await browser.newPage({viewport:{width:512,height:512},deviceScaleFactor:1});page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  page.on('requestfailed',request=>errors.push(`${request.url()}: ${request.failure()?.errorText}`));page.on('response',response=>{if(response.status()>=400)errors.push(`${response.status()} ${response.url()}`);});
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?capture-review=1`,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>Boolean(window.__voxkeraReview));
  const loaded=await page.evaluate(text=>window.__voxkeraReview.load(text),input.text);assert.equal(loaded.sourceHash,sourceHash);assert.deepEqual(loaded.metrics,input.asset.metrics);
  const renderer=await page.locator('canvas').evaluate(canvas=>{const gl=canvas.getContext('webgl2')||canvas.getContext('webgl'),ext=gl.getExtension('WEBGL_debug_renderer_info');return{version:gl.getParameter(gl.VERSION),renderer:gl.getParameter(ext?ext.UNMASKED_RENDERER_WEBGL:gl.RENDERER)};});
  const profile={version:plan.version,projection:'orthographic',views:plan.views,passes:plan.passes,neutral:'key .6 / fill 1 / white lights / vertex AO retained',albedo:'palette RGB through unlit emissive materials; vertex AO, emission and lights excluded',silhouette:'black material on white; vertex colors disabled',game:'fixed alpha PI/4, beta .65; real 64x64 / 128x128 render buffers',framing:'per-pose center follows translation; fixed maximum sampled-pose diagonal * 1.2 including dummy attachments for motion; world-union bounds recorded separately',browserVersion:browser.version(),renderer,deviceScaleFactor:1,args,bundleHash,plan};
  profile.nodeVersion=process.version;profile.compilerVersion=runtimeVersion;
  profile.harnessHash=hash(['review.mjs','review-plan.mjs','../png-visual-gate.cjs'].map(file=>file+':'+hash(fs.readFileSync(new URL(file,import.meta.url)))).join('\n'));
  const profileHash=hash(JSON.stringify(profile)),parent=path.resolve(options.out,sourceHash);fs.mkdirSync(parent,{recursive:true});destination=path.join(fs.realpathSync(parent),profileHash);
  try{fs.mkdirSync(destination);}catch(error){if(error.code==='EEXIST')fail('OutputExists','Review output already exists; choose another directory',2);throw error;}
  const deadline=performance.now()+REVIEW_LIMITS.timeoutMs;let category='',resetShot,resetHash;
  async function capture(shot){
   if(performance.now()>deadline)fail('ReviewTimeout','Review exceeded its bounded capture time');
   await page.setViewportSize({width:shot.size,height:shot.size});
   const state=await page.evaluate(shot=>window.__voxkeraReview.shot({pose:shot.pose,pass:shot.pass,view:shot.view,attachments:shot.attachments}),shot);
   assert.equal(state.sourceHash,sourceHash);assert.ok(state.finiteTransforms);assert.ok(state.attachments.every(item=>item.error<1e-6));
   const frame=await page.evaluate(()=>window.__voxkeraDiagnostics().frames);
   await page.waitForFunction(frame=>window.__voxkeraDiagnostics().frames>frame+2&&window.__voxkeraDiagnostics().ready,frame);
   const buffers=await page.locator('canvas').evaluate(canvas=>{const gl=canvas.getContext('webgl2')||canvas.getContext('webgl');return{width:canvas.width,height:canvas.height,drawingWidth:gl.drawingBufferWidth,drawingHeight:gl.drawingBufferHeight};});
   assert.deepEqual(Object.values(buffers),[shot.size,shot.size,shot.size,shot.size],'Capture must use the declared actual WebGL render buffer');
   const png=await page.locator('canvas').screenshot();assert.equal(png.readUInt32BE(16),shot.size);assert.equal(png.readUInt32BE(20),shot.size);
   const pixels=gate.visualGate(png,{width:shot.size,height:shot.size},{minColors:2,minForeground:Math.min(250,shot.size**2*.005)});
   return{png,result:{...shot,sha256:hash(png),width:shot.size,height:shot.size,buffers,nonblank:pixels,state}};
  }
  for(const shot of plan.shots){
   if(shot.category!==category){category=shot.category;await page.evaluate(({poses,attachments})=>window.__voxkeraReview.frame(poses,attachments),{poses:category==='motion'?plan.poses:[{clip:null,time:0}],attachments:category==='motion'});}
   const{png,result}=await capture(shot);write(shot.file,png);captures.push(result);if(shot.category==='motion'&&shot.pose.clip===null){resetShot=shot;resetHash=result.sha256;}
  }
  const reset=await capture(resetShot);assert.equal(reset.result.sha256,resetHash,'Stopping/returning to rest must restore identical pixels in the same frame');
  const sourceState=await page.evaluate(()=>window.__voxkeraReview.stats());assert.equal(sourceState.sourceHash,sourceHash);
  await page.evaluate(()=>window.__voxkeraReview.dispose());const cleanup=await page.evaluate(()=>window.__voxkeraReview.stats());assert.deepEqual([cleanup.meshes,cleanup.nodes,cleanup.materials],[0,0,0]);assert.deepEqual(errors,[]);
  // Contact sheet contains original captured PNGs; captions are escaped data.
  const groups=new Map();for(const shot of captures){const key=shot.category==='motion'?`Motion / ${shot.pose.clip??'rest pose'}`:shot.category==='views'?`Views / ${shot.pass}`:`Game readability / ${shot.size} px`;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(shot);}
  const sections=[...groups].map(([label,shots])=>`<section><h2>${escape(label)}</h2><div class="grid">${shots.map(shot=>`<figure><img width="144" height="144" src="data:image/png;base64,${fs.readFileSync(path.join(destination,shot.file)).toString('base64')}" alt="${escape(shot.file)}"><figcaption>${escape(shot.pass)} / ${escape(shot.view)}<br>${escape(shot.pose.clip??'rest')} t=${Number(shot.pose.time.toFixed(4))} / ${shot.size}px</figcaption></figure>`).join('')}</div></section>`).join('');
  const html=`<!doctype html><html lang="en"><meta charset="utf-8"><link rel="icon" href="data:,"><title>Voxkera review</title><style>body{margin:0;padding:20px;background:#e8e9e6;color:#18252b;font:12px system-ui}h1{font-size:20px}h2{font-size:14px;margin:22px 0 8px}p{max-width:850px}.grid{display:grid;grid-template-columns:repeat(5,156px);gap:10px}figure{margin:0;padding:6px;background:white}img{display:block;object-fit:contain;image-rendering:pixelated}figcaption{font-size:10px;line-height:1.4;overflow-wrap:anywhere}</style><h1>${escape(input.asset.recipe.id)} / ${escape(plan.version)}</h1><p>Source ${sourceHash}. Actual Babylon captures; visual fidelity and human approval not evaluated. Magenta cubes in motion captures are dummy socket attachments. Game views are orthographic RTS review views. Motion camera follows each pose center at a fixed scale; world positions remain in the manifest.</p>${sections}</html>`;
  write('contact-sheet.html',html);
  await page.setViewportSize({width:900,height:700});await page.setContent(html,{waitUntil:'load'});await page.evaluate(()=>Promise.all([...document.images].map(image=>image.decode())));write('contact-sheet.png',await page.screenshot({fullPage:true}));assert.deepEqual(errors,[]);
  const result={...input.report,stage:'review',rendered:true,visualStatus:'notEvaluated',humanApproval:'notEvaluated',sourceHash,runtimeVersion,profileHash,profile,captures,restResetSha256:resetHash,cleanup,consoleErrors:errors,output:destination,manifest:path.join(destination,'summary.json'),contactSheet:path.join(destination,'contact-sheet.html'),contactSheetPng:path.join(destination,'contact-sheet.png')};
  write('recipe.json',input.text);write('summary.json',JSON.stringify(result,null,2)+'\n');return result;
 }catch(error){if(destination&&error.code!=='OutputExists'&&fs.existsSync(destination))try{write('failure.json',JSON.stringify({rendered:false,sourceHash,error:String(error),errors}));}catch{}throw error;}
 finally{await browser?.close();await new Promise(resolve=>server.httpServer.close(resolve));}
}
