import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, formatDiagnostic } from '@arv/threads-check';
import { helpersOf, keyRegistration, registration } from '@arv/threads/compiled';
import { source } from './programs.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const project = join(root, 'artifacts', 'compiler-input');
const runtime = '@arv/threads';
const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
const tsconfig = await readFile(join(root, 'tsconfig.json'), 'utf8');
const write = async (directory, name, contents) => {
  const path = join(directory, name);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
};
const diagnostics = result => [...result.diagnostics, ...result.typeDiagnostics];
const compileProject = directory => compile(join(directory, 'tsconfig.json'), { runtime, check: true, types: true });
const sha256 = contents => createHash('sha256').update(contents).digest('hex');
const inputs = {
  'src/page.ts': await readFile(join(root, 'src/page.ts'), 'utf8'),
  'src/work.ts': await readFile(join(root, 'src/work.ts'), 'utf8'),
  'src/generated.ts': source(),
};
for (const [file, contents] of Object.entries({ 'tsconfig.json': tsconfig, ...inputs })) {
  await write(project, file, contents);
}
const result = compileProject(project);
const errors = diagnostics(result);
if (errors.length) throw new Error(errors.map(error => formatDiagnostic(error, root)).join('\n'));

const diagnosticProject = join(project, 'ownership');
await write(diagnosticProject, 'tsconfig.json', tsconfig);
await write(diagnosticProject, 'src/move.ts', `import { share } from '@arv/threads';
export function good(value: number) {
  const data = { value };
  return share(data).value;
}
export function bad(value: number) {
  const data = { value };
  share(data);
  return data.value;
}
export function badAlias(value: number) {
  const data = { value };
  const payload = { data };
  share(payload);
  return data.value;
}
`);
const ownership = diagnostics(compileProject(diagnosticProject));
const codes = ownership.map(error => error.code).sort((a, b) => a - b);
if (JSON.stringify(codes) !== '[96003,96005]') {
  throw new Error(`Unexpected ownership diagnostics: ${ownership.map(error => formatDiagnostic(error, root)).join('\n')}`);
}

const erasedTs = contents => stripTypeScriptTypes(contents);
const assets = new Map([
  ['index.html', `<!doctype html><meta charset="utf-8"><script type="module">
import './runtime/heap.js';
import './src/page.js';
</script>`],
]);
for (const file of (await readdir(runtimeDir)).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts')).sort()) {
  const contents = erasedTs(await readFile(join(runtimeDir, file), 'utf8'))
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
  assets.set(`runtime/${basename(file, '.ts')}.js`, contents);
}
const generated = result.files.find(file => basename(file.fileName) === 'generated.ts');
if (!generated) throw new Error('Missing compiler output for generated programs');
const helpers = helpersOf(generated.code, runtime);
for (const helper of ['newStruct', 'retain', 'release', 'store', 'F64']) {
  if (!helpers[helper] || !generated.code.includes(helpers[helper])) {
    throw new Error(`Generated programs lack lowering for ${helper}`);
  }
}

const builds = {};
const specifiers = {
  [runtime]: '../runtime/threads.js',
  [`${runtime}/browser`]: '../runtime/browser.js',
  [`${runtime}/heap`]: '../runtime/heap.js',
};
for (const mode of ['compiled', 'erased']) {
  const files = new Map(assets);
  const modules = [];
  for (const { fileName, code, registered } of result.files) {
    const key = relative(project, fileName).replaceAll('\\', '/');
    const input = inputs[key];
    if (input === undefined) throw new Error(`Unexpected compiler input ${key}`);
    const file = key.replace(/\.ts$/u, '.js');
    const variant = mode === 'compiled' ? code : input + registration(input, runtime, code).tail;
    const contents = erasedTs(keyRegistration(variant, runtime, key))
      .replace(/(['"])(@arv\/threads(?:\/browser|\/heap)?)\1/gu,
        (_, quote, specifier) => `${quote}${specifiers[specifier]}${quote}`);
    files.set(file, contents);
    if (registered.length) modules.push(`  ${JSON.stringify(key)}: () => import('../${file}'),`);
  }
  files.set('runtime/modules.js', `export default {\n${modules.join('\n')}\n};\n`);
  builds[mode] = {};
  for (const [file, contents] of files) {
    await write(join(root, 'dist', mode), file, contents);
    builds[mode][file] = sha256(contents);
  }
}
if (builds.compiled['src/generated.js'] === builds.erased['src/generated.js']) {
  throw new Error('Compiled and erased generated programs are identical');
}
await write(join(root, 'dist'), 'build.json', JSON.stringify({
  builds, helpers, ownership: codes, sources: Object.fromEntries(
    Object.entries(inputs).map(([name, text]) => [name, sha256(text)])
  ),
}, null, 2) + '\n');
console.log('H08 ownership diagnostics and specialized output verified.');
