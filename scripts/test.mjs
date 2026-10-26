import path from 'node:path';
import { root, walk, run } from './lib.mjs';
for(const file of walk(path.join(root,'tests')).filter(file=>/smoke-.*\.ts$/.test(file))) {
  console.log(`TEST ${path.relative(root,file)}`);
  process.stdout.write(run(file.endsWith('.ts')?['--import','tsx',file]:[file]));
}
