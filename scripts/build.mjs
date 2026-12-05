import fs from 'node:fs';
import path from 'node:path';
import { root, names, npm, run, removeOwned } from './lib.mjs';
const check=process.argv.includes('--typecheck');
for (const name of [...names,...(check?['example-character','example-asset-game','example-terrain']:[])]) {
  const dir=path.join(root,name.startsWith('example-')?`examples/${name.slice(8)}`:`packages/${name}`);
  const dist=path.join(dir,'dist');
  if (!check && fs.existsSync(dist)) removeOwned(dist,dir);
  console.log(`${check?'CHECK':'BUILD'} ${name}`);
  if (!check && name === 'voxel-babylon') process.stdout.write(npm(['run', 'build', '--workspace', '@voxkera/voxel-babylon']));
  else process.stdout.write(run([path.join(root,'node_modules/typescript/bin/tsc'),'-p',path.join(dir,'tsconfig.json'),...(check?['--noEmit']:[])]));
}
