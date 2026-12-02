import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, formatDiagnostic } from '@arv/threads-check';
import { transformSync } from 'oxc-transform';
import { keyRegistration } from '@arv/threads/compiled';

const root = fileURLToPath(new URL('.', import.meta.url));
const runtime = '@arv/threads';
const assets = new Map([['index.html', '<!doctype html><meta charset="utf-8"><title>H12</title><script type="module" src="./src/page.mjs"></script>']]);
const sourceHashes = {};
const sha = value => createHash('sha256').update(value).digest('hex');
for (const name of ['spatial-hash.ts', 'sweep.ts']) {
  const relativePath = `../../packages/engine-terrain/src/${name}`;
  const source = await readFile(join(root, relativePath), 'utf8');
  sourceHashes[relativePath] = sha(source);
  const emitted = transformSync(name, source, { target: 'esnext' });
  assert.equal(emitted.errors.length, 0, JSON.stringify(emitted.errors));
  assets.set('production/' + basename(name, '.ts') + '.js', emitted.code);
}
for (const name of (await readdir(join(root, 'src'))).sort().filter(file => file.endsWith('.mjs'))) {
  assets.set('src/' + name, await readFile(join(root, 'src', name), 'utf8'));
}

const output = compile(join(root, 'tsconfig.json'), { runtime, check: true, types: true });
const diagnostics = [...output.diagnostics, ...output.typeDiagnostics];
if (diagnostics.length) throw new Error(diagnostics.map(d => formatDiagnostic(d, root)).join('\n'));
const arv = output.files.find(file => basename(file.fileName) === 'arv.ts');
assert.ok(arv && ['changeLane', 'queryLane'].every(name => arv.registered.includes(name)));
const modules = [];
for (const file of output.files) {
  const name = relative(root, file.fileName).replaceAll('\\', '/');
  const js = name.replace(/\.ts$/u, '.js');
  if (file.registered.length) modules.push(`  ${JSON.stringify(name)}: () => import('../${js}'),`);
  assets.set(js, stripTypeScriptTypes(keyRegistration(file.code, runtime, name))
    .replace(/(['"])@arv\/threads\/browser\1/gu, '$1../runtime/browser.js$1')
    .replace(/(['"])@arv\/threads\1/gu, '$1../runtime/threads.js$1'));
}
const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
for (const name of (await readdir(runtimeDir)).sort().filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
  const js = stripTypeScriptTypes(await readFile(join(runtimeDir, name), 'utf8'))
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
  assets.set('runtime/' + basename(name, '.ts') + '.js', js);
}
assets.set('runtime/modules.js', `export default {\n${modules.join('\n')}\n};\n`);

const files = {};
for (const [file, contents] of assets) {
  const path = join(root, 'dist', file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  files[file] = { sha256: sha(contents), bytes: Buffer.byteLength(contents) };
}
await writeFile(join(root, 'dist', 'build.json'), JSON.stringify({ files, sourceHashes, registered: arv.registered }, null, 2) + '\n');
console.log('H12 checks passed. Browser build uses the production SpatialHashXZ source.');
