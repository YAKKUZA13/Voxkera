import path from 'node:path';
import { root, walk, run } from './lib.mjs';
// Browser smoke tests run separately, after the example applications are built.
for(const file of walk(path.join(root,'tests')).filter(file =>
  /^smoke-.*\.(?:ts|mjs)$/.test(path.basename(file)) && !file.endsWith('-browser.mjs')
)) {
  console.log(`TEST ${path.relative(root,file)}`);
  process.stdout.write(run(file.endsWith('.ts')?['--import','tsx',file]:[file]));
}
