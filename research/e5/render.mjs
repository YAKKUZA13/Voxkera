import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { build,preview } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { compareGeometry,output } from './compare.mjs';
import { generatedGeometryReferences } from '../../scripts/ai-native/geometry-probes.mjs';
import gate from '../../scripts/png-visual-gate.cjs';
const {render}=compareGeometry(),references=generatedGeometryReferences(),root=fileURLToPath(new URL('./viewer/',import.meta.url));
const config={root,configFile:false,logLevel:'error',plugins:[{name:'owned-research-data',configurePreviewServer(server){server.middlewares.use((req,res,next)=>{if(req.url==='/comparison-data.json'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(render));return;}const match=/^\/reference\/([a-z-]+\.svg)$/.exec(req.url);if(match&&references[match[1]]){res.setHeader('Content-Type','image/svg+xml');res.end(references[match[1]]);return;}next();});}}]};
await build(config);const server=await preview({...config,preview:{host:'127.0.0.1',port:0,open:false,strictPort:true}});let browser;const errors=[],captures=[];
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
try{const chrome='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';browser=await chromium.launch({headless:true,executablePath:process.env.TOWER_CHROME||(process.platform==='win32'&&fs.existsSync(chrome)?chrome:undefined),args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const page=await browser.newPage({viewport:{width:1440,height:740},deviceScaleFactor:1});page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
 await page.goto(`http://127.0.0.1:${server.httpServer.address().port}`,{waitUntil:'networkidle'});await page.waitForFunction(()=>window.__geometryReview?.().ready);
 const initial=await page.evaluate(()=>window.__geometryReview().resources);
 for(const probe of render)for(const view of ['front','three-quarter']){await page.locator('#probe').selectOption(probe.id);await page.locator('#view').selectOption(view);const frames=await page.evaluate(()=>window.__geometryReview().frames);await page.waitForFunction(frames=>window.__geometryReview().ready&&window.__geometryReview().frames.every((n,i)=>n>frames[i]+3),frames);
   const gates=[];for(const id of ['baseline','prototype']){const png=await page.locator('#'+id).screenshot();gates.push(gate.visualGate(png,await page.locator('#'+id).boundingBox(),{minColors:2}));}
   const file=`${probe.id}-${view}.png`;await page.screenshot({path:path.join(output,file)});captures.push({id:probe.id,view,file,sha256:hash(fs.readFileSync(path.join(output,file))),gates});assert.deepEqual(await page.evaluate(()=>window.__geometryReview().resources),initial,'Viewer replacements leak resources');
 }
 const renderer=await page.locator('#prototype').evaluate(canvas=>{const gl=canvas.getContext('webgl2');const ext=gl.getExtension('WEBGL_debug_renderer_info');return gl.getParameter(ext?ext.UNMASKED_RENDERER_WEBGL:gl.RENDERER);});assert.deepEqual(errors,[]);
 fs.writeFileSync(path.join(output,'render-manifest.json'),JSON.stringify({ok:true,browser:browser.version(),renderer,viewport:{width:1440,height:740,dpr:1},inputSha256:hash(fs.readFileSync(path.join(output,'render-data.json'))),captures,visualStatus:'captured; human approval not evaluated'},null,2)+'\n');console.log('PASS private sweep comparison: ten actual Babylon captures, nonblank canvases, fixed cameras and stable replacement resources');
}finally{await browser?.close();await new Promise(resolve=>server.httpServer.close(resolve));}
