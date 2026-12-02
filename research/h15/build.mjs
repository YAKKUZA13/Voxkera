import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, formatDiagnostic } from '@arv/threads-check';
import { helpersOf, keyRegistration } from '@arv/threads/compiled';
import { instrument } from '../h07/telemetry.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const parent = join(root, '../h07');
const project = join(root, 'artifacts/compiler-input');
const runtime = '@arv/threads';
const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
const digest = data => createHash('sha256').update(data).digest('hex');
const sources = {};
const assets = new Map([
  ['index.html', '<!doctype html><meta charset="utf-8"><script type="module" src="./src/bridge.mjs"></script>'],
]);
async function write(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}
for (const name of ['tsconfig.json', ...(await readdir(join(parent, 'src'))).sort().map(name => `src/${name}`)]) {
  const data = await readFile(join(parent, name));
  sources[`../h07/${name}`] = digest(data);
  await write(join(project, name), data);
  if (name.endsWith('.mjs')) assets.set(name, data.toString('utf8'));
}
sources['../h07/telemetry.mjs'] = digest(await readFile(join(parent, 'telemetry.mjs')));
for (const file of (await readdir(join(root, 'src'))).sort()) {
  const data = await readFile(join(root, 'src', file), 'utf8');
  sources[`src/${file}`] = digest(data);
  assets.set(`src/${file}`, data);
}

const result = compile(join(project, 'tsconfig.json'), { runtime, check: true, types: true });
const diagnostics = [...result.diagnostics, ...result.typeDiagnostics];
if (diagnostics.length) throw new Error(diagnostics.map(item => formatDiagnostic(item, project)).join('\n'));
const modules = [];
let helpers;
for (const file of result.files) {
  const name = relative(project, file.fileName).replaceAll('\\', '/');
  const js = name.replace(/\.ts$/u, '.js');
  if (file.registered.length) modules.push(`  ${JSON.stringify(name)}: () => import('../${js}'),`);
  const emitted = stripTypeScriptTypes(keyRegistration(file.code, runtime, name))
    .replace(/(['"])@arv\/threads\/browser\1/gu, '$1../runtime/browser.js$1')
    .replace(/(['"])@arv\/threads\/heap\1/gu, '$1../runtime/heap.js$1')
    .replace(/(['"])@arv\/threads\1/gu, '$1../runtime/threads.js$1');
  if (name === 'src/work.ts') {
    helpers = helpersOf(file.code, runtime);
    for (const helper of ['newStruct', 'newSharedArray', 'retain', 'release', 'store', 'quiescent']) {
      assert.ok(helpers[helper] && emitted.includes(`${helpers[helper]}(`), helper);
    }
  }
  assets.set(js, emitted);
}
assert.ok(helpers, 'Missing H07 worker lowering');
assets.set('runtime/modules.js', `export default {\n${modules.sort().join('\n')}\n};\n`);
function runtimeJS(source) {
  return stripTypeScriptTypes(source)
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
}
const runtimePath = 'runtime/runtime.js';
const workPath = 'src/work.js';
let telemetryRuntime;
for (const name of (await readdir(runtimeDir)).sort().filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
  const original = await readFile(join(runtimeDir, name), 'utf8');
  assets.set(`runtime/${basename(name, '.ts')}.js`, runtimeJS(original));
  if (name === 'runtime.ts') {
    telemetryRuntime = runtimeJS(instrument(original));
    sources['node_modules/@arv/threads/dist/runtime.ts'] = digest(original);
  }
}
assert.ok(telemetryRuntime);
const work = assets.get(workPath);
const marker = /function marker\(id\s*\) \{\r?\n/gu;
assert.equal([...work.matchAll(marker)].length, 1, 'H07 marker changed');
const bounded = work.replace(marker, header => header + '  id %= 64;\n');
const variants = {
  'bounded-notes': { file: workPath, sha256: digest(bounded) },
  telemetry: { file: runtimePath, sha256: digest(telemetryRuntime) },
};
const files = {};
for (const [file, contents] of assets) {
  const data = Buffer.from(contents);
  await write(join(root, 'dist', file), data);
  files[file] = { sha256: digest(data), bytes: data.length };
}
await write(join(root, 'dist/variants/bounded-notes.js'), bounded);
await write(join(root, 'dist/variants/telemetry.js'), telemetryRuntime);
const h07 = JSON.parse(await readFile(join(parent, 'results/build.json'), 'utf8')).builds.stock;
const h07Matches = Object.fromEntries([...assets.keys()].filter(file => file.endsWith('.js') && h07[file])
  .map(file => [file, { original: h07[file].sha256, rebuilt: files[file].sha256,
    equal: h07[file].sha256 === files[file].sha256 }]));
await write(join(root, 'dist/build.json'), JSON.stringify({ sources, files, variants, h07Matches, helpers }, null, 2) + '\n');
console.log(`H15 compiled H07 workload and pinned runtime. ${Object.values(h07Matches).filter(row => row.equal).length}/${Object.keys(h07Matches).length} original JS hashes match exactly.`);
