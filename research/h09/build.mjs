import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, formatDiagnostic } from '@arv/threads-check';
import { helpersOf, keyRegistration } from '@arv/threads/compiled';

const root = fileURLToPath(new URL('.', import.meta.url));
const runtime = '@arv/threads';
const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
const out = join(root, 'dist');
const digest = data => createHash('sha256').update(data).digest('hex');
const assets = new Map([['index.html', await readFile(join(root, 'index.html'), 'utf8')]]);
const modules = [];
const result = compile(join(root, 'tsconfig.json'), { runtime, check: true, types: true });
const diagnostics = [...result.diagnostics, ...result.typeDiagnostics];
if (diagnostics.length) throw new Error(diagnostics.map(item => formatDiagnostic(item, root)).join('\n'));
const arv = result.files.find(file => basename(file.fileName) === 'arv.ts');
if (!arv?.registered.includes('laneJob')) throw new Error('ARV worker entry point is not registered');
const helpers = helpersOf(arv.code, runtime);
for (const name of ['F64', 'newSharedArray', 'newStruct']) {
  if (!helpers[name] || !arv.code.includes(helpers[name])) throw new Error(`ARV lowering lacks ${name}`);
}
for (const file of result.files) {
  const name = relative(root, file.fileName).replaceAll('\\', '/');
  const js = name.replace(/\.ts$/u, '.js');
  if (file.registered.length) modules.push(`  ${JSON.stringify(name)}: () => import('../${js}'),`);
  assets.set(js, stripTypeScriptTypes(keyRegistration(file.code, runtime, name))
    .replace(/(['"])@arv\/threads\/browser\1/gu, '$1../runtime/browser.js$1')
    .replace(/(['"])@arv\/threads\1/gu, '$1../runtime/threads.js$1'));
}
for (const name of (await readdir(join(root, 'src'))).sort().filter(file => file.endsWith('.mjs'))) {
  assets.set(`src/${name}`, await readFile(join(root, 'src', name), 'utf8'));
}
for (const name of (await readdir(runtimeDir)).sort().filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
  assets.set(`runtime/${basename(name, '.ts')}.js`, stripTypeScriptTypes(await readFile(join(runtimeDir, name), 'utf8'))
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1'));
}
assets.set('runtime/modules.js', `export default {\n${modules.join('\n')}\n};\n`);
const files = {};
for (const [file, contents] of assets) {
  const path = join(out, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  files[file] = { sha256: digest(contents), bytes: Buffer.byteLength(contents) };
}
await writeFile(join(out, 'build.json'), JSON.stringify({ helpers, workerEntry: 'laneJob', files }, null, 2) + '\n');
console.log('H09 types, ownership, worker registration and SharedArray lowering verified.');
