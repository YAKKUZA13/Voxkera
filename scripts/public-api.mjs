import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { root,names,walk,readJson } from './lib.mjs';
const program=ts.createProgram(names.map(n=>path.join(root,'packages',n,'dist/index.d.ts')),{module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,target:ts.ScriptTarget.ES2022,skipLibCheck:true});
const checker=program.getTypeChecker(),snapshot={};
for(const name of names) {
  const dir=path.join(root,'packages',name,'dist'),source=program.getSourceFile(path.join(dir,'index.d.ts'));
  const exports=checker.getExportsOfModule(checker.getSymbolAtLocation(source)).map(s=>s.name).sort();
  const declarations=Object.fromEntries(walk(dir).filter(f=>f.endsWith('.d.ts')).map(f=>[path.relative(dir,f).split(path.sep).join('/'),crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
  snapshot[`@voxkera/${name}`]={exports,declarations};
}
const file=path.join(root,'docs/public-api.json');
if(process.argv.includes('--update')) {
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(snapshot,null,2)+'\n');
  fs.writeFileSync(path.join(root,'docs/public-api.md'),'# Public API\n\nGenerated from the shipped declaration graph. Import package roots only. `npm run check:api` detects export or declaration changes; review and run `npm run api:update` for an intentional API change.\n\n'+Object.entries(snapshot).map(([name,{exports}])=>`## ${name}\n\n${exports.map(name=>'\x60'+name+'\x60').join(', ')}\n`).join('\n'));
} else assert.deepEqual(snapshot,readJson(file),'Public declarations changed: review before npm run api:update');
console.log(`PASS public API: ${Object.keys(snapshot).length} packages, exports and declaration signatures`);
