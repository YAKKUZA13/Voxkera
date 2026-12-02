import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, formatDiagnostic } from '@arv/threads-check';
import { keyRegistration } from '@arv/threads/compiled';

const root = fileURLToPath(new URL('.', import.meta.url));
const buildDir = join(root, 'dist');
const digest = data => createHash('sha256').update(data).digest('hex');
const assets = new Map([['index.html', await readFile(join(root, 'index.html'), 'utf8')]]);
const engine = {};
const productionSources = ['voxel-greedy.ts', 'voxel-helpers.ts'];
for (const name of productionSources) {
  const relativePath = `../../packages/voxel-core/src/${name}`;
  const source = await readFile(join(root, relativePath), 'utf8');
  engine[relativePath] = digest(source);
  assets.set(`engine/${basename(name, '.ts')}.js`, stripTypeScriptTypes(source));
}
for (const name of (await readdir(join(root, 'src'))).sort().filter(file => file.endsWith('.mjs'))) {
  assets.set(`src/${name}`, await readFile(join(root, 'src', name), 'utf8'));
}

const runtime = '@arv/threads';
const result = compile(join(root, 'tsconfig.json'), { runtime, check: true, types: true });
const diagnostics = [...result.diagnostics, ...result.typeDiagnostics];
if (diagnostics.length) throw new Error(diagnostics.map(item => formatDiagnostic(item, root)).join('\n'));
const entry = result.files.find(file => basename(file.fileName) === 'arv-job.ts');
assert.ok(entry?.registered.includes('executeArv'), 'ARV entry was not registered');
const name = relative(root, entry.fileName).replaceAll('\\', '/');
assets.set('src/arv-job.js', stripTypeScriptTypes(keyRegistration(entry.code, runtime, name))
  .replace(/(['"])@arv\/threads\1/gu, '$1../runtime/threads.js$1'));
const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
for (const file of (await readdir(runtimeDir)).sort().filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
  const js = stripTypeScriptTypes(await readFile(join(runtimeDir, file), 'utf8'))
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
  assets.set(`runtime/${basename(file, '.ts')}.js`, js);
}
assets.set('runtime/modules.js', `export default { ${JSON.stringify(name)}: () => import('../src/arv-job.js') };\n`);
const files = {};
for (const [file, contents] of assets) {
  const path = join(buildDir, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  files[file] = { sha256: digest(contents), bytes: Buffer.byteLength(contents) };
}
await writeFile(join(buildDir, 'build.json'), JSON.stringify({ engine, registered: entry.registered, files }, null, 2) + '\n');
console.log('H11 ownership and types checked, exact production mesher emitted, ARV worker entry registered.');
