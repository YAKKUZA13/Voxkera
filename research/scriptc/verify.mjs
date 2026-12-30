import {readFileSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
const src=readFileSync('dist/bench.ts','utf8')
const check=src.replace('mode<3','mode<1').replace('t<240','t<2')
  .replace('check+=n','console.log(n); for(let j=0;j<n;j++) console.log(out[j]); check+=n')
  .split('    console.log(check)')[0]+'  }\n}\nbench()\n'
writeFileSync('dist/verify.ts',check)
const run=(bin,...args)=>execFileSync(bin,args,{encoding:'utf8',maxBuffer:4000000}).trim().split(/\s+/).map(Number)
execFileSync(process.execPath,['node_modules/scriptc/launcher.mjs','build','dist/verify.ts','--optimization','speed','--node-islands','off','-o','dist/verify.exe'],{stdio:'inherit'})
const ref=run(process.execPath,'dist/verify.ts')
assert.deepEqual(run('dist/verify.exe'),ref)
assert.deepEqual(run('node_modules/@oven/bun-windows-x64/bin/bun.exe','dist/verify.ts'),ref)
assert.equal(ref.length,ref[0]+ref[ref[0]+1]+2)
console.log('Matched rectangles',ref[0],ref[ref[0]+1])
