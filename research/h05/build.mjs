import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = join(root, 'dist');
const files = ['index.html', ...(await readdir(join(root, 'src'))).sort().map(file => `src/${file}`)];
const manifest = {};
for (const file of files) {
  const contents = await readFile(join(root, file));
  const target = join(out, file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents);
  manifest[file] = createHash('sha256').update(contents).digest('hex');
}
await writeFile(join(out, 'build.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Built ${files.length} browser files for H05`);
