import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { root, names, npm, readJson, walk } from './lib.mjs';
export function pack() {
  const output=path.join(root,'artifacts/packages');fs.mkdirSync(output,{recursive:true});
  const packages=[];
  for(const name of names) {
    const dir=path.join(root,'packages',name), m=readJson(path.join(dir,'package.json'));
    for(const file of walk(path.join(dir,'dist')).filter(p=>/\.(js|d\.ts)$/.test(p))) {
      assert.ok(!/(@tower\/|(?:client|server|shared)\/src|\.\.\/.*\/src\/)/.test(fs.readFileSync(file,'utf8')),`Source/game path in ${file}`);
    }
    const [entry]=JSON.parse(npm(['pack',dir,'--json','--ignore-scripts','--pack-destination',output]));
    const files=entry.files.map(f=>f.path);
    assert.ok(files.includes('dist/index.js')&&files.includes('dist/index.d.ts'));
    assert.ok(files.every(f=>f==='package.json'||f==='README.md'||/^(LICENSE|LICENCE|NOTICE)(\..*)?$/i.test(f)||f.startsWith('dist/')||(name==='engine-recipe'&&f.startsWith('skills/'))));
    assert.ok(!files.some(f=>f.startsWith('src/')||/\.env|ritual|sanctum|voxel-builders|parts-library|kit-assembler/.test(f)));
    const bytes=fs.readFileSync(path.join(output,entry.filename));
    packages.push({name:m.name,version:m.version,filename:entry.filename,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),integrity:entry.integrity,files});
  }
  const manifest={schemaVersion:1,packages};
  fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  console.log(`PACK ${packages.length} ESM packages -> ${output}`);
  return {output,manifest};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) pack();
