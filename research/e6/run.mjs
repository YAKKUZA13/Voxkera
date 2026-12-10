import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { build,preview } from 'vite';
import { chromium } from 'playwright';
import { buildBenchmarkManifest,cameraEvents,hash,compilerIdentity,sourceIdentity } from './manifest.mjs';
import {root} from '../../scripts/lib.mjs';
import gate from '../../scripts/png-visual-gate.cjs';
import {assertResumeEnvironment} from './environment-guard.mjs';
const args=process.argv.slice(2),smoke=args.includes('--smoke'),tag=args[args.indexOf('--tag')+1]||'';
const bounded=args.includes('--bounded-only');
const selectedTag=args.includes('--tag')?tag:bounded?'stage-ii-bounded':smoke?'e6-01-smoke':'e6-01-full';if(!/^[a-z0-9][a-z0-9-]{0,63}$/.test(selectedTag))throw new Error('Use a safe output tag');
const output=path.join(root,'artifacts/ai-native',selectedTag);fs.mkdirSync(output,{recursive:true});
const rawFile=path.join(output,'trials.ndjson'),identity=hash(JSON.stringify(compilerIdentity)+sourceIdentity+['manifest.mjs','run.mjs','environment-guard.mjs','resource-leases.mjs','viewer/bounded-regions.js','viewer/main.js','viewer/index.html'].map(file=>fs.readFileSync(new URL(file,import.meta.url))).join(''));
const oldMeta=path.join(output,'environment.json'),previousEnvironment=fs.existsSync(oldMeta)?JSON.parse(fs.readFileSync(oldMeta)):null;
if(previousEnvironment&&(!args.includes('--resume')||previousEnvironment.harnessSha256!==identity))throw new Error('Existing data: use another tag or --resume with identical harness');
if(fs.existsSync(rawFile)&&!previousEnvironment)throw new Error('Trials without environment provenance: use a new tag');
const done=new Map(fs.existsSync(rawFile)?fs.readFileSync(rawFile,'utf8').trim().split('\n').filter(Boolean).map(line=>{const item=JSON.parse(line);return[item.key,item];}):[]);
const worlds=new Map(),bodies=new Map();for(const size of [50,500,5000])for(const pattern of ['shared','unique']){const world=buildBenchmarkManifest(size,pattern);worlds.set(`${size}:${pattern}`,world.manifest);for(const[key,value]of world.bodies)bodies.set(key,value);}
const lab=fileURLToPath(new URL('./viewer/',import.meta.url)),config={root:lab,configFile:false,logLevel:'error',plugins:[{name:'controlled-assets',configurePreviewServer(server){server.middlewares.use((req,res,next)=>{const match=/^\/assets\/([a-f0-9]{64})\.json\?delay=(0|60|180)$/.exec(req.url);if(!match||!bodies.has(match[1])){next();return;}const body=bodies.get(match[1]);res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');res.setHeader('Content-Length',Buffer.byteLength(body));setTimeout(()=>{if(!res.destroyed)res.end(body);},Number(match[2]));});}}]};
await build(config);const server=await preview({...config,preview:{host:'127.0.0.1',port:0,strictPort:true,open:false}});let browser;let completed=done.size;
try{const chrome='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';browser=await chromium.launch({headless:true,executablePath:process.env.TOWER_CHROME||(process.platform==='win32'&&fs.existsSync(chrome)?chrome:undefined),args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const environment={node:process.version,os:`${os.platform()} ${os.release()}`,arch:os.arch(),cpu:os.cpus()[0]?.model??'unknown',logicalCpus:os.cpus().length,browser:browser.version(),backend:'WebGL2 / requested ANGLE SwiftShader',harnessSha256:identity,compilerIdentity,repetitions:smoke?1:10,scope:'Controlled localhost response latency. Shared case: eight real recipes maximum; unique case: one independently colored box marker recipe per instance. Software renderer only. Not the full device/network matrix.'};
 // Verify the actual graphics backend even if all tasks have already completed.
 const probe=await browser.newPage({viewport:{width:960,height:700},deviceScaleFactor:1});
 try{await probe.goto(`http://127.0.0.1:${server.httpServer.address().port}`,{waitUntil:'networkidle'});await probe.waitForFunction(()=>window.__streamingReady,null,{timeout:10000});Object.assign(environment,await probe.evaluate(()=>window.__streamingEnvironment()));}finally{await probe.close();}
 if(previousEnvironment)assertResumeEnvironment(previousEnvironment,environment);
 else fs.writeFileSync(oldMeta,JSON.stringify(environment,null,2)+'\n');
 const scenarios=bounded?[50,500,5000].map(size=>({size,pattern:'unique',latency:0,route:'walk',warm:false})):smoke?[{size:50,pattern:'shared',latency:60,route:'walk',warm:false}]:[...[50,500,5000].flatMap(size=>[{size,pattern:'shared',latency:60,route:'walk',warm:false},{size,pattern:'unique',latency:0,route:'walk',warm:false}]),...[{route:'teleport',warm:false,latency:60},{route:'sprint',warm:false,latency:60},{route:'oscillate',warm:false,latency:60},{route:'walk',warm:true,latency:60},{route:'walk',warm:false,latency:0},{route:'walk',warm:false,latency:180}].map(extra=>({size:500,pattern:'shared',...extra}))];
 const tasks=[];for(const scenario of scenarios)for(let repeat=0;repeat<(smoke?1:10);repeat++)for(const mode of bounded?['lazy','bounded']:['eager','lazy','predictive'])tasks.push({...scenario,repeat,mode});
 // Seeded order mitigates always warming the same policy first; paired events/geometry stay fixed.
 let seed=2811;for(let i=tasks.length-1;i>0;i--){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const j=seed%(i+1);[tasks[i],tasks[j]]=[tasks[j],tasks[i]];}
 for(const task of tasks){const key=JSON.stringify(task);if(done.has(key))continue;const page=await browser.newPage({viewport:{width:960,height:700},deviceScaleFactor:1}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  try{await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`,{waitUntil:'networkidle'});assert.deepEqual(errors,[],'Browser bootstrap');await page.waitForFunction(()=>window.__streamingReady,null,{timeout:10000});
   assertResumeEnvironment(environment,{...environment,...await page.evaluate(()=>window.__streamingEnvironment())});
   const manifest=worlds.get(`${task.size}:${task.pattern}`),events=cameraEvents(manifest,task.route);const result=await page.evaluate(config=>window.__runStreaming(config),{...task,manifest,events,capture:task.repeat===0});
   assert.deepEqual(errors,[]);assert.equal(result.activeInstances,task.mode==='eager'?task.size:25);const released=await page.evaluate(()=>window.__streamingReleased);assert.deepEqual(released,{meshes:0,nodes:0,materials:0});
   if(task.mode==='bounded')assert.ok(result.residencySamples.every(row=>row.entries<=64&&row.activeInstances===25&&row.retainedBytes<=32*1024*1024&&row.reservedBytes===0));
   if(result.snapshotPng){const png=Buffer.from(result.snapshotPng.split(',')[1],'base64');gate.visualGate(png,{width:960,height:600},{minColors:2});const file=`${task.size}-${task.pattern}-${task.route}-${task.latency}-${task.warm}-${task.mode}.png`;fs.writeFileSync(path.join(output,file),png);result.capture=file;delete result.snapshotPng;}
   const entry={key,task,manifestSha256:hash(JSON.stringify(manifest)),events,result};fs.appendFileSync(rawFile,JSON.stringify(entry)+'\n');done.set(key,entry);completed++;console.log(`PASS ${completed}/${tasks.length}: ${task.size} ${task.pattern} ${task.mode} ${task.route} ${task.latency}ms warm=${task.warm} initial=${result.initialReadyMs.toFixed(1)}ms`);
  }catch(error){console.error('Browser failures:',JSON.stringify(errors));throw error;}finally{await page.close();}
 }
 fs.writeFileSync(path.join(output,'complete.json'),JSON.stringify({ok:true,trials:done.size,expected:tasks.length,harnessSha256:identity},null,2)+'\n');
}finally{await browser?.close();await new Promise(resolve=>server.httpServer.close(resolve));}
