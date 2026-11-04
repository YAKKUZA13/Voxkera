import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright';
import {root} from './lib.mjs';
import {buildPilotPlan,defaultPilotProtocol,pilotReviewForms,validatePilotReview} from './ai-native/pilot-core.mjs';
import {pilotReviewPage} from './ai-native/pilot-review-page.mjs';
const directory=fs.mkdtempSync(path.join(root,'artifacts/ai-native/pilot-review-test-')),dataset=JSON.parse(fs.readFileSync(path.join(root,'tests/ai-native/evaluation/pilot-dataset.json'),'utf8')),plan=buildPilotPlan(dataset,defaultPilotProtocol(),fs.readFileSync(path.join(root,'skills/voxkera-assets/PORTABLE_PROMPT.md'),'utf8')),all=pilotReviewForms(plan),sample=all.samples.find(sample=>sample.scores!==null),ref=dataset.references.find(item=>item.reference.sha256===sample.referenceSha256);
fs.copyFileSync(path.join(root,'tests/ai-native/evaluation',ref.reference.path),path.join(directory,'reference.png'));
sample.referenceFile='./reference.png';sample.captures=[{view:'Synthetic test capture, not a generated trial',image:'./reference.png'}];sample.responseText='<script>fetch("https://example.test/do-not-fetch")</script>';const forms={samples:[sample]};fs.writeFileSync(path.join(directory,'index.html'),pilotReviewPage(forms));
let browser;const external=[],errors=[];try{const installed='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';browser=await chromium.launch({headless:true,executablePath:process.env.TOWER_CHROME||(process.platform==='win32'&&fs.existsSync(installed)?installed:undefined)});const page=await browser.newPage({viewport:{width:1100,height:900}});page.on('pageerror',error=>errors.push(error.message));page.on('request',request=>{if(/^https?:/.test(request.url()))external.push(request.url());});await page.goto(pathToFileURL(path.join(directory,'index.html')).href,{waitUntil:'load'});
 assert.equal(await page.locator('pre').textContent(),sample.responseText);await page.locator('#download').click();assert.match(await page.locator('#status').textContent(),/Enter your ID/);
 await page.locator('#reviewer').fill('synthetic-browser-fixture-not-real-human');await page.locator('#human').check();for(const key of ['silhouette','features','palette','rig'])await page.locator('#score-'+key).selectOption('3');for(let i=0;i<sample.mustHave.length;i++)await page.locator('#feature-'+i).selectOption('true');await page.locator('#ready').selectOption('true');await page.locator('#defects').fill('Synthetic test rating; no real evaluation conducted');
 const download=page.waitForEvent('download');await page.locator('#download').click();const file=await download,rows=JSON.parse(fs.readFileSync(await file.path(),'utf8'));assert.equal(rows.length,1);validatePilotReview(plan,rows[0]);assert.equal(rows[0].sampleId,sample.sampleId);assert.equal(Object.hasOwn(rows[0],'group'),false);assert.equal(Object.hasOwn(rows[0],'prompt'),false);assert.deepEqual(external,[]);assert.deepEqual(errors,[]);await page.screenshot({path:path.join(directory,'rating-page.png')});
 console.log('PASS anonymous review page: offline reference/captures, script text escaped, explicit self-attestation, complete rubric export, no treatment labels or external requests; synthetic UI test only');
}finally{await browser?.close();}
