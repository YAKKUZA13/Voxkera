/** Local release preparation only. No npm publish, login or remote mutations. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {root,names,readJson,npm} from './lib.mjs';
const args=process.argv.slice(2),get=flag=>{const i=args.indexOf(flag);return i<0?undefined:args[i+1];};
const version=get('--version'),license=get('--license'),licenseFile=path.resolve(root,get('--license-file')||'LICENSE');
const repository=get('--repository'),dry=args.includes('--dry-run');
assert.ok(/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version??''),'Supply an exact --version, e.g. 0.1.0');
assert.ok(license&&license!=='UNLICENSED','Select a license explicitly with --license; create the corresponding LICENSE file yourself');
assert.ok(licenseFile.startsWith(root+path.sep),'License file must be inside this repository');
if(repository)assert.ok(/^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(repository),'Use a GitHub repository URL without credentials');
const changes=names.map(name=>({name:`@voxkera/${name}`,version,private:false,license,licenseFile:path.relative(root,licenseFile),publishConfig:{access:'public',registry:'https://registry.npmjs.org/'}}));
console.log(JSON.stringify({dryRun:dry,published:false,repository,changes},null,2));
if(dry)process.exit(0);
assert.ok(fs.existsSync(licenseFile)&&fs.statSync(licenseFile).isFile(),'Create the selected LICENSE file before preparing a public release');
const licenseText=fs.readFileSync(licenseFile,'utf8');assert.ok(licenseText.trim().length>30,'License file is empty or incomplete');
const repositoryUrl=repository?'git+'+repository.replace(/\/$/,'').replace(/\.git$/,'')+'.git':undefined;
for(const name of names){
  const dir=path.join(root,'packages',name),m=readJson(path.join(dir,'package.json'));
  m.version=version;m.private=false;m.license=license;m.publishConfig={access:'public',registry:'https://registry.npmjs.org/'};
  for(const dependency of Object.keys(m.dependencies??{}))if(dependency.startsWith('@voxkera/'))m.dependencies[dependency]=version;
  if(repository)m.repository={type:'git',url:repositoryUrl,directory:`packages/${name}`};
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(m,null,2)+'\n');fs.writeFileSync(path.join(dir,'LICENSE'),licenseText);
  const readme=path.join(dir,'README.md');fs.writeFileSync(readme,fs.readFileSync(readme,'utf8').replace('Private extraction, UNLICENSED.',`License: ${license}.`));
}
const rootManifest=readJson(path.join(root,'package.json'));rootManifest.version=version;rootManifest.license=license;
assert.equal(rootManifest.private,true,'The root must remain private');
if(repository)rootManifest.repository={type:'git',url:repositoryUrl};
fs.writeFileSync(path.join(root,'package.json'),JSON.stringify(rootManifest,null,2)+'\n');
const rootReadme=path.join(root,'README.md');
if(fs.existsSync(rootReadme))fs.writeFileSync(rootReadme,fs.readFileSync(rootReadme,'utf8').replace('Private npm workspace monorepo; UNLICENSED.',`npm workspace monorepo. License: ${license}.`));
for(const name of fs.readdirSync(path.join(root,'examples'))) {
  const exampleFile=path.join(root,'examples',name,'package.json');
  if(!fs.existsSync(exampleFile))continue;
  const example=readJson(exampleFile);assert.equal(example.private,true,`Example ${name} must remain private`);
  for(const dependency of Object.keys(example.dependencies??{}))if(dependency.startsWith('@voxkera/'))example.dependencies[dependency]=version;
  fs.writeFileSync(exampleFile,JSON.stringify(example,null,2)+'\n');
}
process.stdout.write(npm(['install','--package-lock-only','--ignore-scripts','--no-audit','--no-fund']));
console.log('Prepared locally. Run npm run ci and npm publish --dry-run for each library. Publishing remains a separate manual command.');
