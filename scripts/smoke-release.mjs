/** Exercise public-release preparation and npm dry runs in a disposable copy. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {root,names,npm,readJson,removeOwned} from './lib.mjs';
const tracked=[path.join(root,'package.json'),...names.map(n=>path.join(root,'packages',n,'package.json'))];
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const before=tracked.map(hash),sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'voxkera-release-smoke-'));
let ok=false;
try {
  for(const name of ['package.json','package-lock.json','packages','scripts','examples','tests','docs','skills','research']) {
    const from=path.join(root,name);fs.cpSync(from,path.join(sandbox,name),{recursive:true,filter:file=>!path.relative(from,file).split(path.sep).some(p=>['node_modules','dist','.git','artifacts'].includes(p))});
  }
  fs.writeFileSync(path.join(sandbox,'LICENSE'),'Release smoke-test fixture only. This text is test input for package metadata; it is not the project license or a license grant.\n');
  npm(['ci','--ignore-scripts','--no-audit','--no-fund'],sandbox);
  npm(['run','release:prepare','--','--version','0.1.1-release-test.0','--license','MIT','--license-file','LICENSE','--repository','https://github.com/example/Voxkera'],sandbox);
  assert.equal(readJson(path.join(sandbox,'package.json')).private,true);
  assert.equal(readJson(path.join(sandbox,'examples/character/package.json')).private,true);
  for(const name of fs.readdirSync(path.join(sandbox,'examples'))) {
    const file=path.join(sandbox,'examples',name,'package.json');if(!fs.existsSync(file))continue;
    const example=readJson(file);assert.equal(example.private,true);
    for(const [dependency,version] of Object.entries(example.dependencies??{}))if(dependency.startsWith('@voxkera/'))assert.equal(version,'0.1.1-release-test.0');
  }
  const output=npm(['run','ci'],sandbox);fs.mkdirSync(path.join(root,'artifacts'),{recursive:true});fs.writeFileSync(path.join(root,'artifacts/release-smoke-ci.log'),output);
  for(const name of names){npm(['publish','--workspace',`@voxkera/${name}`,'--access','public','--tag','release-test','--dry-run','--ignore-scripts'],sandbox);console.log(`PASS publish dry-run: @voxkera/${name}`);}
  assert.deepEqual(tracked.map(hash),before,'Release smoke mutated the actual project');
  fs.writeFileSync(path.join(root,'artifacts/release-smoke.json'),JSON.stringify({ok:true,published:false,isolatedWorkspace:sandbox,actualManifestsUnchanged:true,testVersion:'0.1.1-release-test.0',packages:names},null,2)+'\n');
  ok=true;console.log('PASS isolated release preparation, CI and six npm publish dry runs. Actual release manifests are unchanged; nothing published.');
} finally {if(ok)removeOwned(sandbox,os.tmpdir());else console.log(`Release smoke retained for review: ${sandbox}`);}
