import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, formatDiagnostic } from '@arv/threads-check';
import { helpersOf, keyRegistration } from '@arv/threads/compiled';
import { instrument } from './telemetry.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const runtime = '@arv/threads';
const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
const src = join(root, 'src');
const out = join(root, 'dist');
const hash = data => createHash('sha256').update(data).digest('hex');
const compileStart = performance.now();
const output = compile(join(root, 'tsconfig.json'), { runtime, check: true, types: true });
const compileMs = performance.now() - compileStart;
const diagnostics = [...output.diagnostics, ...output.typeDiagnostics];
if (diagnostics.length) throw new Error(diagnostics.map(diagnostic => formatDiagnostic(diagnostic, root)).join('\n'));
const compiled = new Map(output.files.map(file => [resolve(file.fileName), file]));
const contents = new Map([['index.html', await readFile(join(root, 'index.html'), 'utf8')]]);
const modules = [];
const inspections = {};

const specifiers = { [runtime]: '../runtime/threads.js', [`${runtime}/browser`]: '../runtime/browser.js', [`${runtime}/heap`]: '../runtime/heap.js' };
for (const file of (await readdir(src)).sort().filter(file => /(?:\.ts|\.mjs)$/u.test(file))) {
  const path = join(src, file);
  if (file.endsWith('.mjs')) {
    contents.set(`src/${file}`, await readFile(path, 'utf8'));
    continue;
  }
  const entry = compiled.get(path);
  if (!entry) throw new Error(`Missing compiler output for ${file}`);
  const key = `src/${file}`;
  const target = `src/${basename(file, '.ts')}.js`;
  if (entry.registered.length) modules.push(`  ${JSON.stringify(key)}: () => import('../${target}'),`);
  const emitted = stripTypeScriptTypes(keyRegistration(entry.code, runtime, key)).replace(
    /(['"])(@arv\/threads(?:\/browser|\/heap)?)\1/gu,
    (_, quote, specifier) => `${quote}${specifiers[specifier]}${quote}`,
  );
  if (file === 'work.ts') {
    const helpers = helpersOf(entry.code, runtime);
    for (const helper of ['newStruct', 'newSharedArray', 'retain', 'release', 'store', 'quiescent']) {
      if (!helpers[helper] || !emitted.includes(`${helpers[helper]}(`)) throw new Error(`Missing compiled ${helper}`);
    }
    inspections.helpers = helpers;
    inspections.workSha256 = hash(emitted);
  }
  contents.set(target, emitted);
}
contents.set('runtime/modules.js', `export default {\n${modules.join('\n')}\n};\n`);

function runtimeJS(source) {
  return stripTypeScriptTypes(source)
    .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
    .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
}
let instrumented;
for (const file of (await readdir(runtimeDir)).sort().filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
  const original = await readFile(join(runtimeDir, file), 'utf8');
  const name = `runtime/${basename(file, '.ts')}.js`;
  contents.set(name, runtimeJS(original));
  if (file === 'runtime.ts') instrumented = runtimeJS(instrument(original));
}
if (!instrumented || !inspections.helpers) throw new Error('Missing H07 instrumentation or compiled work audit');

const builds = {};
for (const mode of ['stock', 'telemetry']) {
  builds[mode] = {};
  for (const [name, source] of contents) {
    const code = name === 'runtime/runtime.js' && mode === 'telemetry' ? instrumented : source;
    const path = join(out, mode, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, code);
    builds[mode][name] = { sha256: hash(code), bytes: Buffer.byteLength(code) };
  }
}
await writeFile(join(out, 'build.json'), JSON.stringify({ compileMs, inspections, builds }, null, 2) + '\n');
console.log('H07 types, ownership and lowering verified. Only the telemetry runtime adds allocator accounting.');
