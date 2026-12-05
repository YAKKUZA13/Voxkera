import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const output = join(root, 'dist');
const runtime = dirname(fileURLToPath(import.meta.resolve('@arv/threads')));
const assets = {};

async function emit(name, source) {
  const file = join(output, name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, source);
  assets[name] = createHash('sha256').update(source).digest('hex');
}

for (const name of (await readdir(runtime)).filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts')).sort()) {
  const original = await readFile(join(runtime, name), 'utf8');
  const source = stripTypeScriptTypes(original)
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
  await emit(`runtime/${basename(name, '.ts')}.js`, source);
}
await emit('runtime/modules.js', 'export default {"src/arv-job.js": () => import("../src/arv-job.js")};\n');
for (const name of (await readdir(join(root, 'src'))).sort()) {
  await emit(`src/${name}`, await readFile(join(root, 'src', name)));
}
await emit('index.html', await readFile(join(root, 'index.html')));
await writeFile(join(output, 'build.json'), JSON.stringify(assets, null, 2) + '\n');
console.log(`Built ${Object.keys(assets).length} browser modules and entry files for H04`);
